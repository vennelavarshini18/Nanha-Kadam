"""Supervisor-only audit facts and 30-day ward indicators."""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import (
    Action, Child, Facility, HouseholdLocationUpdate, Illness, Immunisation, Measurement,
    MeasurementAudit, Referral, Risk, SupplyReport, ThrStock, User, VhsndSession,
    VhsndWeightCheck, Visit, Ward,
)
from app.models.derived import DqEvent
from app.models.followups import VisitFollowupEvent
from app.services.referrals import REFERRAL_CONTEXTS
from app.services.thresholds import load_recovery_thresholds

IST = timezone(timedelta(hours=5, minutes=30))


def _day(value):
    if isinstance(value, datetime):
        return value.replace(tzinfo=value.tzinfo or timezone.utc).astimezone(IST).date()
    return value


def _inside(value, start, end):
    return value is not None and start <= _day(value) <= end


def _index(rows, key):
    grouped = defaultdict(list)
    for row in rows:
        grouped[getattr(row, key)].append(row)
    return grouped


def _last(rows, attr, date_limit):
    return max((r for r in rows if getattr(r, attr) <= date_limit),
               key=lambda r: getattr(r, attr), default=None)


def _age_months(child, end):
    return (end - child.dob).days / 30.4375


def _rate(n, total):
    return round(100 * n / total, 1) if total else None


def _metric(n, total):
    return {"count": n, "total": total, "pct": _rate(n, total)}


def _trend(current, prior):
    a, b = current["pct"], prior["pct"]
    if current["total"] is None:
        a, b = current["count"], prior["count"]
    if a is None or b is None:
        return None
    return "up" if a - b > 0.5 else "down" if b - a > 0.5 else "flat"


def _active(child, end, age_group):
    age = _age_months(child, end)
    return (
        0 <= age < 72 and (child.enrolled_at is None or _day(child.enrolled_at) <= end)
        and (child.status != "MIGRATED_OUT" or (child.migrated_on and child.migrated_on > end))
        and (age_group == "ALL" or (age < 36 if age_group == "HOME" else age >= 36))
    )


def _is_nrc(referral, facility_types):
    context = REFERRAL_CONTEXTS.get(referral.criteria)
    if context:
        return context["type"] == "NRC"
    return facility_types.get(referral.facility_id) == "NRC" or not referral.facility_id


def _post_sam_recovered(referrals, readings, risk, history, start, end, facility_types, rules):
    hold_days = rules["post_sam_window_days"]
    for referral in referrals:
        if referral.status != "DISCHARGED" or referral.discharged_on is None or not _is_nrc(referral, facility_types):
            continue
        eligible = referral.discharged_on + timedelta(days=hold_days)
        dates = sorted(reading.date for reading in readings if eligible <= reading.date <= end
                       and reading.l1_class == "NORMAL" and reading.oedema is False)
        confirmed = next((day for day in dates if (day - dates[0]).days >= rules["yellow_confirm_days"]), None)
        if _inside(confirmed, start, end):
            return True
    if risk is None or risk.tier_transition != "RECOVERED" or not _inside(risk.asof, start, end):
        return False
    since = start - timedelta(days=hold_days)
    return (
        any(reading.l1_class == "SAM" and _inside(reading.date, since, end) for reading in readings)
        or any(row.l1_class == "SAM" and _inside(row.asof, since, end) for row in history)
    )


def _last_sync_label(sync_at, now):
    if sync_at is None:
        return None
    minutes = max(0, int((now - sync_at).total_seconds() / 60))
    if minutes >= 1440:
        return f"Synced {minutes // 1440}d ago"
    if minutes >= 60:
        return f"Synced {minutes // 60}h ago"
    return f"Synced {minutes}m ago"


def _summarize(ward_id, children, data, end, age_group):
    start = end - timedelta(days=29)
    illness_start = end - timedelta(days=13)
    selected = [child for child in children if _active(child, end, age_group)]
    household_ids = {child.household_id for child in selected}
    child_ids = {child.child_id for child in selected}
    sam = watch = recovery = health = weighed = gps_total = gps_verified = gps_out = vaccines = illness = nrc = 0
    quality = observations = due = on_time = overdue = recovered = checked_readings = passed_checks = 0
    for child in selected:
        cid = child.child_id
        readings = data["measurements"][cid]
        clean = [m for m in readings if m.meas_id not in data["rejected"]]
        latest = _last(clean, "date", end)
        active_risk = _last(data["risk"][cid], "asof", end)
        # Older seed records can predate the daily risk history.
        risk_is_current = active_risk and (latest is None or active_risk.asof >= latest.date)
        l1 = active_risk.l1_class if risk_is_current else getattr(latest, "l1_class", None)
        tier = active_risk.tier if risk_is_current else getattr(latest, "tier", None)
        urgent = tier == "RED" or l1 == "SAM"
        sam += l1 == "SAM"
        flags = active_risk.l2_flags if risk_is_current else []
        trigger = active_risk.trigger if risk_is_current else None
        drift = trigger == "EARLY_DRIFT" or "SILENT_DROPOFF" in flags or (
            _age_months(child, end) < 24 and "FLATLINE" in flags)
        watch += not urgent and (l1 == "MAM" or (tier == "YELLOW" and drift))
        if risk_is_current and tier == "YELLOW":
            transition = active_risk.tier_transition
            recovery += transition == "STEP_DOWN" or (transition == "HELD_RECOVERY"
                and active_risk.trigger in {"POST_SAM_MONITORING", "POST_SAM_STEPDOWN"})
        if tier == "GREEN":
            recovered += _post_sam_recovered(data["referrals"][cid], clean, active_risk, data["risk"][cid],
                                             start, end, data["facilities"], data["recovery_rules"])
        nrc += sum(1 for row in data["referrals"][cid] if _day(row.created) <= end
                   and row.status not in {"COMPLETED", "CANCELLED"}
                   and (row.status not in {"DISCHARGED", "CLOSED"} or row.discharged_on)
                   and (row.discharged_on is None or row.discharged_on > end) and _is_nrc(row, data["facilities"]))
        doses = sum(1 for row in data["vaccines"][cid] if row.due < end and (row.given is None or row.given > end)
                    and (row.status != "GIVEN" or row.given is not None))
        episodes = sum(1 for row in data["illness"][cid] if _inside(row.start, illness_start, end)
                       and any(kind in row.type.upper() for kind in ("FEVER", "DIARRH")))
        vaccines += doses
        illness += episodes
        health += bool(doses or episodes)
        weighed += any(_inside(m.date, start, end) and m.weight_kg > 0 for m in clean)
        observations += sum(_inside(m.date, start, end) for m in readings)
        flagged = {m.meas_id for m in readings if _inside(m.date, start, end) and m.meas_id in data["rejected"]}
        flagged.update(event.meas_id for event in data["dq"][ward_id]
                       if event.meas_id in {m.meas_id for m in readings} and _inside(event.detected_at, start, end))
        quality += len(flagged)
        for reading in readings:
            if not _inside(reading.date, start, end):
                continue
            if reading.meas_id in flagged:
                checked_readings += 1
            elif reading.meas_id in data["accepted"]:
                checked_readings += 1
                passed_checks += 1
        for visit in data["visits"][cid]:
            if not _inside(visit.actual, start, end) or _age_months(child, visit.actual) >= 36 or "HOME" not in visit.type:
                continue
            out = (visit.gps_status in {"OUT_OF_RANGE", "NEAR"}
                   or visit.dist_bucket in {">450m", "<=450m"} or (visit.dist_m or 0) > 150)
            gps_total += 1
            gps_out += out
            gps_verified += visit.gps_status == "VERIFIED" and not out
        tasks = [(a.due, a.resolved_at if a.status in {"DONE", "RE_MEASURED", "REFERRED", "CLOSED", "COMPLETED"} else None)
                 for a in data["actions"][cid] if not a.override_not_applicable and _day(a.created) <= end]
        followups = defaultdict(dict)
        for event in data["followups"][cid]:
            if _day(event.updated_at) <= end:
                followups[event.followup_id][event.stage] = event
        for items in followups.values():
            task = items.get("ASSIGNED") or items.get("REPORTED")
            if task:
                tasks.append((task.due, items["CONFIRMED"].updated_at if "CONFIRMED" in items else None))
        for deadline, closed in tasks:
            if _inside(deadline, start, end):
                due += 1
                on_time += closed is not None and _day(closed) <= deadline
                overdue += deadline < end and (closed is None or _day(closed) > end)

    pin_updates = sum(row.household_id in household_ids and _inside(row.received_at, start, end)
                      for row in data["pins"][ward_id])
    scale_checks = sum(_inside(session.session_date, start, end)
                       and any(sample.get("child_id") in child_ids for sample in check.samples)
                       for session, check in data["scales"][ward_id])
    quality += scale_checks + sum(event.meas_id is None and _inside(event.detected_at, start, end)
                                  for event in data["dq"][ward_id])
    stock = [row for row in data["stocks"][ward_id] if (row.stockout_flag or (row.stockout_days or 0) > 0)
             and _inside(date.fromisoformat(row.month + "-01"), start, end)]
    months = {row.month for row in stock}
    stockout = len(stock) + sum(row.month not in months and _inside(row.reported_at, start, end)
                                for row in data["reports"][ward_id])
    total = len(selected)
    return {
        "urgent": _metric(sam, total), "watch": _metric(watch, total), "recovery": _metric(recovery, total),
        "health": _metric(health, total), "coverage": _metric(weighed, total),
        "gps": _metric(gps_verified, gps_total), "quality": _metric(quality, observations),
        "field": _metric(gps_verified + passed_checks, gps_total + checked_readings),
        "closure": _metric(on_time, due), "stockout": _metric(stockout, None),
        "post_sam_hold": recovery, "gps_verified": gps_verified, "gps_out_of_range": gps_out,
        "post_sam_recovered": recovered, "gps_verified_pct": _rate(gps_verified, gps_total),
        "gps_out_of_range_count": gps_out, "dq_alerts_count": quality,
        "pin_updates": pin_updates, "dq_alerts": quality, "scale_checks": scale_checks,
        "followup_closure_pct": _rate(on_time, due), "pending_overdue": overdue,
        "stockout_count": stockout, "open_nrc": nrc, "overdue_vaccines": vaccines, "illness_14d": illness,
    }


def build_ward_audit(db: Session, asof: date, ward_id: Optional[str] = None, age_group: str = "ALL") -> dict:
    wards = db.query(Ward).order_by(Ward.ward_no).all() if ward_id is None else db.query(Ward).filter_by(ward_id=ward_id).all()
    ward_ids = [ward.ward_id for ward in wards]
    children = db.query(Child).filter(Child.ward_id.in_(ward_ids), Child.deleted_at.is_(None), Child.is_practice.is_(False)).all()
    child_ids = [child.child_id for child in children]

    def child_rows(model):
        return db.query(model).filter(model.child_id.in_(child_ids), model.deleted_at.is_(None)).all()

    def ward_rows(model):
        return db.query(model).filter(model.ward_id.in_(ward_ids), model.deleted_at.is_(None)).all()

    users = {user.user_id: user for user in db.query(User).filter(User.ward_id.in_(ward_ids), User.role == "AWW").all()}
    visits = child_rows(Visit)
    measurements = child_rows(Measurement)
    audits = db.query(MeasurementAudit.meas_id, MeasurementAudit.accepted).filter(
        MeasurementAudit.meas_id.in_([row.meas_id for row in measurements])).all()
    accepted = {meas_id for meas_id, passed in audits if passed is True}
    rejected = {meas_id for meas_id, passed in audits if passed is False}
    dq = db.query(DqEvent).filter(DqEvent.ward_id.in_(ward_ids)).all()
    scales = defaultdict(list)
    for session, check in db.query(VhsndSession, VhsndWeightCheck).join(
        VhsndWeightCheck, VhsndSession.session_id == VhsndWeightCheck.session_id,
    ).filter(VhsndSession.ward_id.in_(ward_ids), VhsndSession.deleted_at.is_(None),
             VhsndWeightCheck.deleted_at.is_(None)).all():
        scales[session.ward_id].append((session, check))
    data = {
        "measurements": _index(measurements, "child_id"), "visits": _index(visits, "child_id"),
        "risk": _index(db.query(Risk).filter(Risk.child_id.in_(child_ids), Risk.asof <= asof).all(), "child_id"),
        "actions": _index(child_rows(Action), "child_id"), "referrals": _index(child_rows(Referral), "child_id"),
        "vaccines": _index(child_rows(Immunisation), "child_id"), "illness": _index(child_rows(Illness), "child_id"),
        "followups": _index(child_rows(VisitFollowupEvent), "child_id"),
        "stocks": _index(db.query(ThrStock).filter(ThrStock.ward_id.in_(ward_ids)).all(), "ward_id"),
        "reports": _index(ward_rows(SupplyReport), "ward_id"), "pins": _index(ward_rows(HouseholdLocationUpdate), "ward_id"),
        "scales": scales, "dq": _index(dq, "ward_id"), "accepted": accepted, "rejected": rejected,
        "facilities": dict(db.query(Facility.facility_id, Facility.type).all()),
        "recovery_rules": load_recovery_thresholds(),
    }
    wards_by_child = _index(children, "ward_id")
    sync = {}
    summaries = []
    indicators = ("urgent", "watch", "recovery", "health", "coverage", "gps", "quality", "field", "closure", "stockout")
    now = datetime.now(timezone.utc)
    for ward in wards:
        worker = users.get(ward.aww_user_id) or next((user for user in users.values() if user.ward_id == ward.ward_id), None)
        sync_at = getattr(worker, "last_sync_at", None)
        if sync_at:
            sync[ward.ward_id] = sync_at.replace(tzinfo=sync_at.tzinfo or timezone.utc)
        current = _summarize(ward.ward_id, wards_by_child[ward.ward_id], data, asof, age_group)
        previous = _summarize(ward.ward_id, wards_by_child[ward.ward_id], data, asof - timedelta(days=30), age_group)
        summaries.append({"ward_id": ward.ward_id, "last_sync_at": sync.get(ward.ward_id),
                          "last_sync_label": _last_sync_label(sync.get(ward.ward_id), now), **current,
                          "trend_30d": {key: _trend(current[key], previous[key]) for key in indicators}})
    earliest = asof - timedelta(days=59)
    return {
        "asof": asof, "wards": summaries, "last_sync_at": sync,
        "dq_events": [{"dq_id": event.dq_id, "ward_id": event.ward_id, "meas_id": event.meas_id,
                       "type": event.type, "detected_at": event.detected_at}
                      for event in dq if _inside(event.detected_at, earliest, asof)],
        "accepted_measurements": [{"meas_id": row.meas_id} for row in measurements
                                  if row.meas_id in accepted and _inside(row.date, earliest, asof)],
        "rejected_measurements": [{"meas_id": row.meas_id} for row in measurements
                                  if row.meas_id in rejected],
        "visit_distances": {row.visit_id: row.dist_m for row in visits if row.dist_m is not None
                            and _inside(row.actual, earliest, asof)},
        "thr_stock": [{"stock_id": row.stock_id, "ward_id": row.ward_id, "month": row.month,
                       "stockout_flag": row.stockout_flag, "stockout_days": row.stockout_days}
                      for rows in data["stocks"].values() for row in rows
                      if earliest.strftime("%Y-%m") <= row.month <= asof.strftime("%Y-%m")],
    }
