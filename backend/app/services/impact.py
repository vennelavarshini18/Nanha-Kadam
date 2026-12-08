"""F6 Mera Prabhaav worker impact metrics and supervisor verification service (ops_scope)."""

from __future__ import annotations

import calendar
import json
from datetime import date, datetime, timezone
from typing import Any, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.core import Action, Child, Measurement, MeasurementAudit, Referral, User, Visit, Ward, Risk
from app.models.derived import DqEvent, ImpactVerification, WorkerImpactMonthly
from app.models.hero import CounsellingPlay
from app.services.thresholds import load_thresholds
from app.services.dq_detectors import common_weight_rounding_share, detect_heaping_share
from app.services.llm_gateway import llm_json

_TIER_SEVERITY = {"GREEN": 0, "YELLOW": 1, "RED": 2}


def _ensure_impact_table(db: Session) -> None:
    ImpactVerification.__table__.create(bind=db.get_bind(), checkfirst=True)


def _month_cutoff(month: Optional[str], db: Session) -> tuple[str, date]:
    if month and len(month) >= 7:
        m_str = month[:7]
    else:
        latest_dt = db.query(Measurement.date).filter(Measurement.deleted_at.is_(None)).order_by(Measurement.date.desc()).first()
        m_str = latest_dt[0].strftime("%Y-%m") if latest_dt and latest_dt[0] else "2026-10"
    try:
        yr, mo = int(m_str[:4]), int(m_str[5:7])
        last_day = calendar.monthrange(yr, mo)[1]
        return f"{yr:04d}-{mo:02d}", date(yr, mo, last_day)
    except (ValueError, IndexError):
        return "2026-10", date(2026, 10, 31)


def _meas_tier_rank(m: Measurement) -> Optional[int]:
    if m.oedema or (m.muac_cm is not None and m.muac_cm < 11.5) or (m.z_wfh is not None and m.z_wfh < -3.0):
        return 2
    if (m.muac_cm is not None and m.muac_cm < 12.5) or (m.z_wfh is not None and m.z_wfh < -2.0):
        return 1
    if m.z_wfh is not None or m.muac_cm is not None or m.weight_kg is not None:
        return 0
    return None


def compute_ward_impact(
    db: Session,
    ward_id: str,
    user_id: Optional[str] = None,
    month: Optional[str] = None,
) -> dict[str, Any]:
    """Compute clean non-ranking F6 impact metrics for a ward (excluding practice children)."""
    _ensure_impact_table(db)
    thresholds = load_thresholds().impact
    month_str, cutoff_date = _month_cutoff(month, db)
    month_start = cutoff_date.replace(day=1)

    ward = db.get(Ward, ward_id)
    target_uid = user_id or (ward.aww_user_id if ward else None)
    if target_uid is None:
        aww = db.query(User).filter(User.ward_id == ward_id, User.role == "AWW").first()
        target_uid = aww.user_id if aww else None

    children = (
        db.query(Child)
        .filter(
            Child.ward_id == ward_id,
            Child.is_practice.is_(False),
            Child.deleted_at.is_(None),
        )
        .all()
    )
    child_ids = [c.child_id for c in children]

    if not child_ids:
        rec_id = f"imp_{ward_id}_{month_str}"
        ver = db.query(ImpactVerification).filter(
            ImpactVerification.ward_id == ward_id, ImpactVerification.month == month_str,
            ImpactVerification.user_id == target_uid,
        ).first()
        return {
            "id": ver.id if ver else rec_id,
            "user_id": target_uid,
            "ward_id": ward_id,
            "month": month_str,
            "children_followed": 0,
            "flagged_early": 0,
            "improved": 0,
            "actions_closed": 0,
            "actions_opened": 0,
            "referrals_completed": 0,
            "visits_confirmed": 0,
            "counselling_plays": 0,
            "verified_at": ver.verified_at if ver else None,
            "verified_by": ver.verified_by if ver else None,
            "praise_note": ver.praise_note if ver else None,
        }

    raw_meas_rows = (
        db.query(Measurement)
        .filter(
            Measurement.child_id.in_(child_ids),
            Measurement.deleted_at.is_(None),
            Measurement.date <= cutoff_date,
        )
        .order_by(Measurement.date.asc())
        .all()
    )
    all_meas_ids = [m.meas_id for m in raw_meas_rows]
    flagged_meas_ids: set[str] = set()
    if all_meas_ids:
        for (mid,) in (
            db.query(MeasurementAudit.meas_id)
            .filter(
                MeasurementAudit.meas_id.in_(all_meas_ids),
                (MeasurementAudit.accepted.is_(False)) | (MeasurementAudit.guardian_msg.is_not(None)),
            )
            .all()
        ):
            flagged_meas_ids.add(mid)
        for (mid,) in (
            db.query(DqEvent.meas_id)
            .filter(DqEvent.meas_id.in_(all_meas_ids), DqEvent.resolved.is_(False))
            .all()
        ):
            if mid:
                flagged_meas_ids.add(mid)
    meas_rows = [m for m in raw_meas_rows if m.meas_id not in flagged_meas_ids]
    meas_by_child: dict[str, list[Measurement]] = {}
    for m in meas_rows:
        meas_by_child.setdefault(m.child_id, []).append(m)

    visit_rows = (
        db.query(Visit)
        .filter(Visit.child_id.in_(child_ids), Visit.deleted_at.is_(None))
        .all()
    )
    visits_by_child: dict[str, list[Visit]] = {}
    visits_confirmed = 0
    for v in visit_rows:
        visits_by_child.setdefault(v.child_id, []).append(v)
        if v.gps_status == "VERIFIED":
            visits_confirmed += 1

    risk_rows = (
        db.query(Risk)
        .filter(Risk.child_id.in_(child_ids), Risk.asof <= cutoff_date)
        .order_by(Risk.asof.desc())
        .all()
    )
    latest_risk: dict[str, Risk] = {}
    for r in risk_rows:
        if r.child_id not in latest_risk:
            latest_risk[r.child_id] = r

    children_followed = 0
    flagged_early = 0
    improved = 0
    yellow_to_green = 0
    red_to_yellow = 0
    month_weights = [float(m.weight_kg) for m in raw_meas_rows if month_start <= m.date <= cutoff_date]
    rounding_share = common_weight_rounding_share(month_weights, load_thresholds().dq.min_measurements_for_rate)
    heaping = (rounding_share is not None and rounding_share >= 0.40) or detect_heaping_share(month_weights) is not None
    for cid in child_ids:
        clean_list = meas_by_child.get(cid, [])
        v_list = visits_by_child.get(cid, [])
        if clean_list or v_list:
            children_followed += 1
        rk = latest_risk.get(cid)
        if rk and rk.l1_class == "NORMAL" and rk.tier != "GREEN":
            flagged_early += 1
        if len(clean_list) >= thresholds.min_clean_measurements:
            first_m, last_m = clean_list[0], clean_list[-1]
            if (last_m.date - first_m.date).days >= thresholds.min_days_between:
                r1 = _meas_tier_rank(first_m)
                r2 = _meas_tier_rank(last_m)
                if r2 is None and rk:
                    r2 = _TIER_SEVERITY.get(rk.tier)
                if r1 is not None and r2 is not None and r2 < r1:
                    improved += 1
            if month_start <= last_m.date and not heaping:
                prior = next((
                    m for m in reversed(clean_list[:-1])
                    if (last_m.date - m.date).days >= thresholds.min_days_between
                ), None)
                if prior is not None:
                    transition = (_meas_tier_rank(prior), _meas_tier_rank(last_m))
                    yellow_to_green += transition == (1, 0)
                    red_to_yellow += transition == (2, 1)

    actions = (
        db.query(Action)
        .filter(Action.child_id.in_(child_ids), Action.deleted_at.is_(None))
        .all()
    )
    actions_opened = len(actions)
    actions_closed = sum(1 for a in actions if a.status in {"DONE", "RE_MEASURED", "CLOSED"})
    due_this_month = [a for a in actions if month_start <= a.due <= cutoff_date]
    def finished_on_time(action: Action) -> bool:
        return bool(action.status in {"DONE", "RE_MEASURED", "CLOSED"}
                    and action.resolved_at and action.resolved_at.date() <= action.due)

    on_time = sum(finished_on_time(a) for a in due_this_month)
    on_time_streak = 0
    for action in sorted(due_this_month, key=lambda a: (a.due, a.created, a.action_id), reverse=True):
        if not finished_on_time(action):
            break
        on_time_streak += 1
    on_time_pct = round(100 * on_time / len(due_this_month)) if due_this_month else None
    eligible = {c.child_id for c in children if 0 <= (cutoff_date - c.dob).days < 1096}
    visited = {
        v.child_id for v in visit_rows
        if v.type == "HOME_VISIT" and v.actual and month_start <= v.actual <= cutoff_date
    }
    verified_visits = sum(
        1 for v in visit_rows if v.type == "HOME_VISIT" and v.actual
        and month_start <= v.actual <= cutoff_date and v.gps_status == "VERIFIED" and not v.gps_coaching
    )
    badges = []
    if on_time_pct is not None and on_time_pct >= 90:
        badges.append("TIMELY_FOLLOWUP")
    if yellow_to_green or red_to_yellow:
        badges.append("RECOVERY")
    if len(month_weights) >= load_thresholds().dq.min_measurements_for_rate and not heaping and not flagged_meas_ids:
        badges.append("MEASUREMENT_QUALITY")
    if eligible and eligible <= visited:
        badges.append("HOME_VISIT_COVERAGE")

    referrals_completed = (
        db.query(Referral)
        .filter(
            Referral.child_id.in_(child_ids),
            Referral.deleted_at.is_(None),
            Referral.status.in_(["ADMITTED", "DISCHARGED", "COMPLETED"]),
        )
        .count()
    )

    counselling_plays = (
        db.query(CounsellingPlay)
        .filter(
            CounsellingPlay.child_id.in_(child_ids),
            CounsellingPlay.completed.is_(True),
        )
        .count()
    )

    ver = (
        db.query(ImpactVerification)
        .filter(
            ImpactVerification.ward_id == ward_id, ImpactVerification.month == month_str,
            ImpactVerification.user_id == target_uid,
        )
        .first()
    )
    return {
        "id": ver.id if ver else f"imp_{ward_id}_{month_str}",
        "user_id": target_uid,
        "ward_id": ward_id,
        "month": month_str,
        "children_followed": children_followed,
        "flagged_early": flagged_early,
        "improved": improved,
        "actions_closed": actions_closed,
        "actions_opened": actions_opened,
        "yellow_to_green": yellow_to_green,
        "red_to_yellow": red_to_yellow,
        "on_time_pct": on_time_pct,
        "on_time_followups": on_time,
        "on_time_streak": on_time_streak,
        "verified_visits_month": verified_visits,
        "badges": badges,
        "referrals_completed": referrals_completed,
        "visits_confirmed": visits_confirmed,
        "counselling_plays": counselling_plays,
        "verified_at": ver.verified_at if ver else None,
        "verified_by": ver.verified_by if ver else None,
        "praise_note": ver.praise_note if ver else None,
    }


def draft_worker_praise(metrics: dict[str, Any]) -> str:
    counts = {key: metrics.get(key) for key in (
        "yellow_to_green", "red_to_yellow", "on_time_pct", "verified_visits_month",
    )}
    fallback = "बच्चों की देखभाल और नियमित फॉलो-अप के लिए आपके प्रयासों की सराहना है।"
    if counts["on_time_pct"] is not None and counts["on_time_pct"] > 0:
        fallback += f" इस माह {counts['on_time_pct']}% फॉलो-अप समय पर हुए।"
    schema = {
        "type": "object",
        "properties": {"praise_hi": {"type": "string", "minLength": 1, "maxLength": 300}},
        "required": ["praise_hi"],
    }

    def validate(out: dict[str, Any]) -> dict[str, Any]:
        praise = out.get("praise_hi")
        if not isinstance(praise, str) or not 1 <= len(praise.strip()) <= 300:
            raise ValueError("Invalid praise draft")
        return {"praise_hi": praise.strip()}

    result = llm_json(
        "impact_praise",
        "Draft two short supportive Hindi sentences using only these anonymized counts. "
        "Do not infer names, places, performance judgments, or medical advice. " + json.dumps(counts),
        schema,
        validate,
    )
    return result.out["praise_hi"] if result else fallback


def list_supervisor_impacts(
    db: Session,
    month: Optional[str] = None,
    ward_id: Optional[str] = None,
) -> tuple[str, list[dict[str, Any]]]:
    _ensure_impact_table(db)
    month_str, _ = _month_cutoff(month, db)
    q = db.query(Ward).order_by(Ward.ward_no.asc(), Ward.ward_id.asc())
    if ward_id:
        q = q.filter(Ward.ward_id == ward_id)
    wards = q.all()
    items = [compute_ward_impact(db, w.ward_id, user_id=w.aww_user_id, month=month_str) for w in wards]
    return month_str, items


def verify_ward_impact(
    db: Session,
    record_id: str,
    supervisor_user_id: str,
    month: Optional[str] = None,
    praise_note: Optional[str] = None,
    verified_at: Optional[datetime] = None,
) -> dict[str, Any]:
    _ensure_impact_table(db)
    month_str, _ = _month_cutoff(month, db)

    target_ward_id: Optional[str] = None
    target_user_id: Optional[str] = None

    ver_existing = db.get(ImpactVerification, record_id)
    if ver_existing is not None:
        target_ward_id = ver_existing.ward_id
        target_user_id = ver_existing.user_id
        month_str = ver_existing.month
    else:
        user_row = db.get(User, record_id)
        if user_row and user_row.ward_id:
            target_user_id = user_row.user_id
            target_ward_id = user_row.ward_id
        else:
            ward_row = db.get(Ward, record_id)
            if ward_row:
                target_ward_id = ward_row.ward_id
                target_user_id = ward_row.aww_user_id
            elif record_id.startswith("imp_"):
                parts = record_id[4:].rsplit("_", 1)
                maybe_ward = db.get(Ward, parts[0])
                if maybe_ward:
                    target_ward_id = maybe_ward.ward_id
                    target_user_id = maybe_ward.aww_user_id
                    if len(parts) == 2 and not month:
                        month_str = parts[1][:7]

    if not target_ward_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Impact target ward not found")

    metrics = compute_ward_impact(db, target_ward_id, user_id=target_user_id, month=month_str)
    ts = verified_at or datetime.now(timezone.utc)
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    rec_key = f"imp_{target_ward_id}_{month_str}"
    clean_praise = (praise_note or "").strip() or "नियमित गृह भेंट और फॉलो-अप के लिए शाबाश!"

    row = (
        db.query(ImpactVerification)
        .filter(ImpactVerification.ward_id == target_ward_id, ImpactVerification.month == month_str)
        .first()
    )
    if row is None:
        db.add(
            ImpactVerification(
                id=rec_key,
                user_id=metrics["user_id"],
                ward_id=target_ward_id,
                month=month_str,
                verified_at=ts,
                verified_by=supervisor_user_id,
                praise_note=clean_praise,
            )
        )
    else:
        row.user_id = metrics["user_id"]
        row.verified_at = ts
        row.verified_by = supervisor_user_id
        row.praise_note = clean_praise

    if metrics["user_id"]:
        wim = db.get(WorkerImpactMonthly, (metrics["user_id"], month_str))
        if wim is None:
            db.add(
                WorkerImpactMonthly(
                    user_id=metrics["user_id"],
                    month=month_str,
                    yellow_to_green=metrics.get("yellow_to_green", 0),
                    on_time_actions=metrics.get("on_time_followups", 0),
                )
            )
        else:
            wim.yellow_to_green = metrics.get("yellow_to_green", 0)
            wim.on_time_actions = metrics.get("on_time_followups", 0)

    db.commit()
    return compute_ward_impact(db, target_ward_id, user_id=metrics["user_id"], month=month_str)
