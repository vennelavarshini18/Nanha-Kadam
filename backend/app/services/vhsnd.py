"""F2: VHSND batch weighing due-list builder and session helpers."""

from __future__ import annotations

from datetime import date
from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import Action, Attendance, Child, Measurement, Risk
from app.schemas.vhsnd import VhsndDueChildRead

_REASON_ORDER = {"RED_OPEN": 0, "REMEASURE": 1, "DUE": 2}


def build_vhsnd_due_list(
    db: Session,
    ward_id: str,
    asof: date,
    session_id: Optional[str] = None,
    session_date: Optional[date] = None,
) -> list[VhsndDueChildRead]:
    """Return ordered list of children due for VHSND weighing in a ward."""
    children = (
        db.query(Child)
        .filter(
            Child.ward_id == ward_id,
            Child.deleted_at.is_(None),
            Child.status.is_distinct_from("MIGRATED_OUT"),
            Child.is_practice.is_(False),
        )
        .all()
    )
    if not children:
        return []

    cids = [c.child_id for c in children]

    already_done_cids: set[str] = set()
    if session_id:
        weighed_rows = (
            db.query(Measurement.child_id)
            .filter(
                Measurement.session_id == session_id,
                Measurement.deleted_at.is_(None),
            )
            .all()
        )
        already_done_cids.update(r[0] for r in weighed_rows)

        if session_date is not None:
            absent_rows = (
                db.query(Attendance.child_id)
                .filter(
                    Attendance.ward_id == ward_id,
                    Attendance.date == session_date,
                    Attendance.present.is_(False),
                    Attendance.deleted_at.is_(None),
                )
                .all()
            )
            already_done_cids.update(r[0] for r in absent_rows)

    risk_rows = (
        db.query(Risk)
        .filter(Risk.child_id.in_(cids))
        .order_by(Risk.asof.desc())
        .all()
    )
    latest_risk: dict[str, Risk] = {}
    for r in risk_rows:
        if r.child_id not in latest_risk:
            latest_risk[r.child_id] = r

    meas_rows = (
        db.query(Measurement)
        .filter(
            Measurement.child_id.in_(cids),
            Measurement.deleted_at.is_(None),
            Measurement.date <= asof,
        )
        .order_by(Measurement.date.desc(), Measurement.measured_at.desc())
        .all()
    )
    latest_meas: dict[str, Measurement] = {}
    for m in meas_rows:
        if m.child_id not in latest_meas:
            latest_meas[m.child_id] = m

    open_actions = (
        db.query(Action)
        .filter(
            Action.child_id.in_(cids),
            Action.deleted_at.is_(None),
            Action.status.in_(["OPEN", "ESCALATED"]),
        )
        .all()
    )
    action_by_child: dict[str, Action] = {}
    for a in open_actions:
        prev = action_by_child.get(a.child_id)
        if prev is None or (a.tier == "RED" and prev.tier != "RED"):
            action_by_child[a.child_id] = a

    due_items: list[tuple[tuple[int, str, str], VhsndDueChildRead]] = []
    for ch in children:
        if ch.child_id in already_done_cids:
            continue

        age_days = max(0, (asof - ch.dob).days)
        age_m = round(age_days / 30.4375, 1)
        last_m = latest_meas.get(ch.child_id)
        days_since = (asof - last_m.date).days if last_m else 999
        act = action_by_child.get(ch.child_id)
        r_obj = latest_risk.get(ch.child_id)

        reason: Optional[str] = None
        if act is not None:
            reason = "RED_OPEN" if act.tier == "RED" else "REMEASURE"
        else:
            cadence_days = 28 if age_m < 24 else 56
            if days_since >= cadence_days:
                reason = "DUE"

        if reason is None:
            continue

        item = VhsndDueChildRead(
            child_id=ch.child_id,
            name=ch.name,
            name_hi=ch.name_hi,
            dob=ch.dob,
            sex=ch.sex,
            age_months=age_m,
            tier=r_obj.tier if r_obj else "GREEN",
            reason=reason,  # type: ignore[arg-type]
            last_weight_kg=last_m.weight_kg if last_m else None,
            last_len_ht_cm=last_m.len_ht_cm if last_m else None,
            last_muac_cm=last_m.muac_cm if last_m else None,
            last_measured_on=last_m.date if last_m else None,
            z_wfh=last_m.z_wfh if last_m else None,
        )
        due_items.append(((_REASON_ORDER[reason], ch.household_id, ch.child_id), item))

    due_items.sort(key=lambda pair: pair[0])
    return [pair[1] for pair in due_items]
