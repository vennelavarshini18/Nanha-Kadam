"""Read-only, dated ward evidence for Poochhiye."""

from __future__ import annotations

from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from operator import ge, gt, le, lt
from zoneinfo import ZoneInfo
from typing import Optional

from sqlalchemy import case, func, inspect, or_, select
from sqlalchemy.orm import Session

from app.models.core import Action, Attendance, Child, Illness, Immunisation, Measurement, Referral, Risk, SupplyReport, Thr, User, Visit
from app.models.derived import ReadinessStatus
from app.models.enums import Tier
from app.models.hero import ReferralEvent
from app.services.poochhiye_intent import WeightCount, normalize_question, spoken_name_key

IST = ZoneInfo("Asia/Kolkata")
_PRIORITY_LIMIT = 3
_TIER_ORDER = {Tier.RED.value: 0, Tier.YELLOW.value: 1, Tier.GREEN.value: 2}
_WARD_TABLES = {
    model.__tablename__ for model in (
        Action, Attendance, Child, Illness, Immunisation, Measurement, ReadinessStatus,
        Referral, ReferralEvent, Risk, SupplyReport, Thr, User, Visit,
    )
}


def ward_database_health(db: Session) -> tuple[bool, bool]:
    try:
        db.execute(select(1))
    except Exception:
        return False, False
    try:
        return True, _WARD_TABLES.issubset(inspect(db.connection()).get_table_names())
    except Exception:
        return True, False


def _end_of_day(asof: date) -> datetime:
    return datetime.combine(asof, time.max, IST).astimezone(timezone.utc)


def _children(ward_id: Optional[str], asof: date):
    query = select(Child.child_id).where(
        Child.deleted_at.is_(None), Child.is_practice.is_(False), Child.dob <= asof,
        or_(Child.enrolled_at.is_(None), Child.enrolled_at <= _end_of_day(asof)),
    )
    return query if ward_id is None else query.where(Child.ward_id == ward_id)


def _latest_risk(db: Session, children, asof: date) -> list[Risk]:
    latest = (
        select(Risk.child_id, func.max(Risk.asof).label("asof"))
        .where(Risk.child_id.in_(children), Risk.asof <= asof)
        .group_by(Risk.child_id).subquery()
    )
    return list(db.scalars(select(Risk).join(latest, (Risk.child_id == latest.c.child_id) & (Risk.asof == latest.c.asof))))


def _child_ref(child: Child) -> dict:
    return {"child_id": child.child_id, "child_name": child.name, "child_name_hi": child.name_hi}


def tool_ward_weight_count(db: Session, ward_id: Optional[str], asof: date, requested: WeightCount) -> dict:
    children = _children(ward_id, asof).cte("weight_roster")
    ranked = select(
        Measurement.child_id, Measurement.weight_kg,
        func.row_number().over(partition_by=Measurement.child_id, order_by=(
            Measurement.date.desc(), Measurement.measured_at.desc().nulls_last(), Measurement.meas_id.desc(),
        )).label("position"),
    ).where(
        Measurement.child_id.in_(select(children.c.child_id)), Measurement.date <= asof,
        Measurement.deleted_at.is_(None), Measurement.is_practice.is_(False),
        Measurement.weight_kg > 0, Measurement.weight_kg < float("inf"),
    ).subquery()
    compare = {"lt": lt, "lte": le, "gt": gt, "gte": ge}[requested.comparison]
    active, measured, matched = db.execute(select(
        func.count(children.c.child_id), func.count(ranked.c.weight_kg),
        func.count(case((compare(ranked.c.weight_kg, requested.threshold_kg), 1))),
    ).select_from(children.outerjoin(ranked, (ranked.c.child_id == children.c.child_id) & (ranked.c.position == 1)))).one()
    return {
        "comparison": requested.comparison, "threshold_kg": requested.threshold_kg,
        "active_children": active, "measured_children": measured, "matching_children": matched,
    }


def tool_child_record(db: Session, ward_id: Optional[str], asof: date, name: Optional[str], child_id: Optional[str]):
    children = select(Child).where(Child.child_id.in_(_children(ward_id, asof))).order_by(Child.child_id)
    if child_id:
        child = db.scalar(children.where(Child.child_id == child_id))
        matches = [child] if child else []
        suggestions = []
    else:
        roster = list(db.scalars(children))
        aliases = {row.child_id: tuple(filter(None, (row.name_hi, row.name))) for row in roster}
        matches = [row for row in roster if any(normalize_question(alias) == name for alias in aliases[row.child_id])]
        spoken_first = spoken_name_key(name or "").split()[:1]
        suggestions = matches or [
            row for row in roster if spoken_first and any(spoken_name_key(alias).split()[:1] == spoken_first for alias in aliases[row.child_id])
        ]
    if len(matches) != 1:
        return {"child_matches": [_child_ref(child) for child in suggestions[:5]]}
    child = matches[0]
    risk = db.scalar(select(Risk).where(Risk.child_id == child.child_id, Risk.asof <= asof).order_by(Risk.asof.desc()).limit(1))
    cutoff = _end_of_day(asof)
    action = db.scalar(select(Action).where(
        Action.child_id == child.child_id, Action.deleted_at.is_(None), Action.created <= cutoff,
        or_(Action.status == "OPEN", Action.resolved_at > cutoff),
    ).order_by(case(_TIER_ORDER, value=Action.tier, else_=len(_TIER_ORDER)), Action.due, Action.action_id).limit(1))
    return {"child_record": {
        **_child_ref(child), "tier": risk.tier if risk and risk.tier in _TIER_ORDER else None,
        "flags": list(risk.l2_flags or []) if risk else [], "action_code": action.action_code if action else None,
    }}


def tool_ward_queue_snapshot(db: Session, ward_id: Optional[str], asof: date, topics: Optional[set[str]] = None) -> dict:
    children = _children(ward_id, asof)
    cutoff = _end_of_day(asof)
    active = db.scalar(select(func.count()).select_from(children.subquery()))
    tier_counts = Counter(row.tier for row in _latest_risk(db, children, asof) if row.tier in _TIER_ORDER)
    actions = select(Action).where(
        Action.child_id.in_(children), Action.deleted_at.is_(None), Action.created <= cutoff,
        or_(Action.status == "OPEN", Action.resolved_at > cutoff),
    )
    priorities = db.execute(
        actions.add_columns(Child).join(Child, Child.child_id == Action.child_id)
        .order_by(case(_TIER_ORDER, value=Action.tier, else_=len(_TIER_ORDER)), Action.due, Action.action_id)
        .limit(_PRIORITY_LIMIT)
    )
    result = {
        "active_children": active,
        "tier_counts": {tier: tier_counts[tier] for tier in _TIER_ORDER},
        "unassessed_children": active - sum(tier_counts.values()),
        "open_actions": db.scalar(select(func.count()).select_from(actions.subquery())),
        "overdue_actions": db.scalar(select(func.count()).select_from(actions.where(Action.due < asof).subquery())),
        "top_actions": [
            {**_child_ref(child), "tier": action.tier, "action_code": action.action_code,
             "trigger": action.trigger, "due": action.due.isoformat() if action.due else None}
            for action, child in priorities
        ],
    }
    if "referrals" in (topics or ()):
        # Referral history is append-only. The current referral status may post-date the cutoff.
        latest_event = (
            select(ReferralEvent.status).where(ReferralEvent.ref_id == Referral.ref_id, ReferralEvent.ts <= cutoff)
            .order_by(ReferralEvent.ts.desc(), ReferralEvent.event_id.desc()).limit(1).scalar_subquery()
        )
        asof_status = case((Referral.updated_at <= cutoff, Referral.status), else_="GENERATED")
        statuses = db.scalars(select(func.coalesce(latest_event, asof_status)).select_from(Referral).where(
            Referral.child_id.in_(children), Referral.deleted_at.is_(None), Referral.created <= cutoff,
        ))
        counts = Counter(statuses)
        result["open_referrals"] = sum(counts[key] for key in ("GENERATED", "SENT", "ADMITTED"))
    if "visits" in (topics or ()):
        result["pending_visits"] = db.scalar(select(func.count()).select_from(Visit).where(
            Visit.child_id.in_(children), Visit.deleted_at.is_(None), Visit.planned <= asof,
            or_(Visit.actual.is_(None), Visit.actual > asof),
        ))
    if "meals" in (topics or ()):
        result["meals_recorded"] = db.scalar(select(func.count()).select_from(Attendance).where(
            Attendance.child_id.in_(children), Attendance.deleted_at.is_(None), Attendance.date == asof,
            Attendance.hcm_taken.is_(True),
        ))
    if "readiness" in (topics or ()):
        latest_ready = (
            select(ReadinessStatus.user_id, func.max(ReadinessStatus.asof).label("asof"))
            .where(ReadinessStatus.asof <= asof).group_by(ReadinessStatus.user_id).subquery()
        )
        readiness = (
            select(ReadinessStatus.status).join(latest_ready, (ReadinessStatus.user_id == latest_ready.c.user_id)
                                               & (ReadinessStatus.asof == latest_ready.c.asof))
            .join(User, User.user_id == ReadinessStatus.user_id).where(User.role == "AWW")
        )
        if ward_id is not None:
            readiness = readiness.where(User.ward_id == ward_id)
        statuses = list(db.scalars(readiness))
        result["readiness_records"] = len(statuses)
        result["workers_ready"] = statuses.count("FIELD_READY")
    return result


def tool_ward_thr_supply(db: Session, ward_id: Optional[str], asof: date) -> dict:
    rows = select(Thr.collected, Thr.collected_on, Thr.miss_reason).where(
        Thr.child_id.in_(_children(ward_id, asof)), Thr.entitled.is_(True),
        Thr.period <= asof.isoformat(),
    )
    counts = Counter()
    for collected, collected_on, miss_reason in db.execute(rows):
        if collected and (collected_on is None or collected_on <= asof):
            counts["collected"] += 1
        elif not collected and miss_reason in {"STOCKOUT", "FAMILY_ABSENT"}:
            counts[miss_reason.lower()] += 1
    reports = select(SupplyReport.kind, SupplyReport.reported_at).where(
        SupplyReport.deleted_at.is_(None), SupplyReport.status == "OPEN",
        SupplyReport.reported_at <= _end_of_day(asof), SupplyReport.month <= asof.isoformat(),
    )
    if ward_id is not None:
        reports = reports.where(SupplyReport.ward_id == ward_id)
    report_rows = db.execute(reports.order_by(SupplyReport.reported_at.desc(), SupplyReport.report_id)).all()
    return {
        "collected": counts["collected"], "stockout": counts["stockout"], "family_absent": counts["family_absent"],
        "open_report_count": len(report_rows),
        "open_reports": [
            {"kind": row.kind, "reported_at": row.reported_at.isoformat()}
            for row in report_rows[:_PRIORITY_LIMIT]
        ],
    }


def tool_ward_vaccines_illness(db: Session, ward_id: Optional[str], asof: date) -> dict:
    children = _children(ward_id, asof)
    overdue = (
        select(Child, func.count(Immunisation.vaccine).label("overdue_doses"))
        .join(Immunisation, Immunisation.child_id == Child.child_id)
        .where(Child.child_id.in_(children), Immunisation.deleted_at.is_(None),
               Immunisation.status == "OVERDUE", Immunisation.due < asof,
               or_(Immunisation.given.is_(None), Immunisation.given > asof))
        .group_by(Child.child_id).order_by(Child.child_id)
    )
    overdue_rows = db.execute(overdue).all()
    lookback = min((asof - date.min).days, 13)
    illness = Counter(db.scalars(select(Illness.type).where(
        Illness.child_id.in_(children), Illness.deleted_at.is_(None),
        Illness.start.between(asof - timedelta(days=lookback), asof),
        Illness.type.in_(("DIARRHOEA", "FEVER")),
    )))
    flags = Counter(flag for row in _latest_risk(db, children, asof) for flag in set(row.l2_flags or ()))
    return {
        "overdue_doses": sum(row.overdue_doses for row in overdue_rows),
        "overdue_children_count": len(overdue_rows),
        "overdue_children": [
            {**_child_ref(child), "overdue_doses": count} for child, count in overdue_rows[:_PRIORITY_LIMIT]
        ],
        "recent_diarrhoea": illness["DIARRHOEA"], "recent_fever": illness["FEVER"],
        "danger_sign_flags": flags["DANGER_SIGN"], "hcm_dropoff_flags": flags["HCM_DROPOFF"],
    }
