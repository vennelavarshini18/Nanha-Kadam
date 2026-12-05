"""L1–L4 clinical risk engine, WHO z-score scoring, and derived table computation."""

from __future__ import annotations

import math
import sys
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from sqlalchemy.orm import Session

PROJECT_ROOT = Path(__file__).resolve().parents[3]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from datagen.who_zscore import (
    MONTH_DAYS,
    classify_l1,
    is_flatline_2m,
    z_hfa,
    z_muac,
    z_wfa,
    z_wfh,
)

from app.models.core import (
    Action,
    Alert,
    Attendance,
    CentreDay,
    Child,
    Illness,
    Immunisation,
    Measurement,
    Risk,
    RiskReason,
    Thr,
)
from app.models.hero import RiskSnapshotWeekly


def score_measurement_who(
    weight_kg: float,
    len_ht_cm: float,
    sex: str,
    age_days: int,
    meas_type: str,
    muac_cm: Optional[float],
    oedema: bool,
) -> dict[str, Any]:
    """Compute exact WHO z-scores and L1 classification."""
    zw = z_wfh(weight_kg, len_ht_cm, sex, age_days, meas_type)
    zwa = z_wfa(weight_kg, sex, age_days)
    zha = z_hfa(len_ht_cm, sex, age_days, meas_type)
    age_months = age_days / MONTH_DAYS
    zmu = (
        z_muac(muac_cm, sex, age_days)
        if muac_cm is not None and age_days >= 91
        else None
    )
    if zmu is not None and math.isnan(zmu):
        zmu = None
    l1 = classify_l1(zw, muac_cm, oedema, age_months)
    return {
        "z_wfh": round(zw, 4),
        "z_wfa": round(zwa, 4),
        "z_hfa": round(zha, 4),
        "z_muac": round(zmu, 4) if zmu is not None else None,
        "l1_class": l1,
    }


def _sigmoid(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-max(-20.0, min(20.0, x))))


def _iso_week_str(d: date) -> str:
    iso = d.isocalendar()
    return f"{iso.year}-W{iso.week:02d}"


def _age_band(age_months: float) -> str:
    if age_months < 6:
        return "0_6M"
    if age_months < 24:
        return "6_24M"
    if age_months < 36:
        return "24_36M"
    return "36_72M"


def compute_child_risk_objects(
    child: Child,
    measurements: list[Measurement],
    thr_rows: list[Thr],
    closed_dates: set[date],
    att_rows: list[Attendance],
    overdue_vaccines: int,
    recent_illnesses: list[Illness],
    asof: date,
) -> tuple[Risk, list[RiskReason], RiskSnapshotWeekly, Optional[Alert], Optional[Action], Optional[Measurement]]:
    """Pure in-memory risk computation (zero DB round-trips)."""
    latest = measurements[-1] if measurements else None
    age_days = max(1, (asof - child.dob).days)
    age_months = age_days / MONTH_DAYS
    band = _age_band(age_months)

    if latest is not None:
        zw = float(latest.z_wfh) if latest.z_wfh is not None else 0.0
        l1 = latest.l1_class or classify_l1(zw, latest.muac_cm, latest.oedema, age_months)
    else:
        zw = 0.0
        l1 = "NORMAL"

    wt_gain_2m: Optional[float] = None
    if len(measurements) >= 3:
        wt_gain_2m = float(measurements[-1].weight_kg - measurements[-3].weight_kg)
    elif len(measurements) == 2:
        wt_gain_2m = float(measurements[-1].weight_kg - measurements[0].weight_kg)
    flatline = is_flatline_2m(wt_gain_2m, child.sex, age_months)

    # Silent Drop-Off: consecutive non-STOCKOUT THR misses
    thr_streak = 0
    for tr in thr_rows:
        if tr.collected:
            thr_streak = 0
        elif tr.miss_reason != "STOCKOUT":
            thr_streak += 1
    silent_dropoff = thr_streak >= 2

    # HCM Drop-Off: only open centre days count!
    open_att = [a for a in att_rows if a.date not in closed_dates]
    open_att.sort(key=lambda a: a.date, reverse=True)
    hcm_absent_recent = sum(1 for a in open_att[:5] if not a.present)
    hcm_dropoff = age_months >= 36 and len(open_att) >= 3 and hcm_absent_recent >= 3

    missed_vaccine = overdue_vaccines >= 1
    has_diarrhoea = any(i.type == "DIARRHOEA" for i in recent_illnesses)

    l2_flags: list[str] = []
    if flatline:
        l2_flags.append("FLATLINE")
    if silent_dropoff:
        l2_flags.append("SILENT_DROPOFF")
    if missed_vaccine:
        l2_flags.append("MISSED_VACCINE")
    if hcm_dropoff:
        l2_flags.append("HCM_DROPOFF")

    contributions: list[tuple[str, float, str]] = []
    logit = -1.9
    if zw < -1.0:
        c_zw = round(min(2.6, (-1.0 - zw) * 1.15), 4)
        logit += c_zw
        contributions.append(("z_wfh", c_zw, "LOW_WEIGHT_FOR_HEIGHT"))
    if flatline:
        logit += 0.95
        contributions.append(("flatline_2m", 0.95, "WEIGHT_FLATLINE_2M"))
    if has_diarrhoea:
        logit += 0.85
        contributions.append(("diarrhoea_14d", 0.85, "RECENT_DIARRHOEA"))
    if silent_dropoff:
        logit += 0.65
        contributions.append(("thr_missed_streak_family", 0.65, "THR_SILENT_DROPOFF"))
    if hcm_dropoff:
        logit += 0.60
        contributions.append(("hcm_missed_streak", 0.60, "HCM_ATTENDANCE_DROP"))
    if missed_vaccine:
        logit += 0.35
        contributions.append(("vaccines_overdue_cnt", 0.35, "VACCINE_OVERDUE"))
    if child.lbw:
        logit += 0.30
        contributions.append(("lbw", 0.30, "LOW_BIRTH_WEIGHT"))

    p30 = round(_sigmoid(logit), 4)
    p60 = round(min(0.99, _sigmoid(logit + 0.35)), 4)

    if l1 == "SAM" or (latest is not None and latest.oedema) or (has_diarrhoea and zw < -2.2):
        tier = "RED"
        action_code = f"ACT_{band}_RED_NRC_REFERRAL"
    elif l1 == "MAM" or flatline or zw < -1.4 or p30 >= 0.38 or silent_dropoff or hcm_dropoff:
        tier = "YELLOW"
        if flatline:
            action_code = f"ACT_{band}_YELLOW_FLATLINE"
        elif silent_dropoff:
            action_code = f"ACT_{band}_YELLOW_THR_FOLLOWUP"
        elif hcm_dropoff:
            action_code = f"ACT_{band}_YELLOW_HCM_FOLLOWUP"
        else:
            action_code = f"ACT_{band}_YELLOW_COUNSEL"
    else:
        tier = "GREEN"
        action_code = f"ACT_{band}_GREEN_ROUTINE"

    if not contributions:
        contributions.append(("z_wfh", 0.0, "GROWTH_ON_TRACK"))
    contributions.sort(key=lambda item: abs(item[1]), reverse=True)

    risk_obj = Risk(
        child_id=child.child_id,
        asof=asof,
        l1_class=l1,
        l2_flags=l2_flags,
        p30=p30,
        p60=p60,
        tier=tier,
        action_code=action_code,
    )
    reason_objs = [
        RiskReason(
            reason_id=f"rsn_{child.child_id}_{asof.isoformat()}_{idx}",
            child_id=child.child_id,
            asof=asof,
            feature=feat,
            contribution=contrib,
            reason_code=rcode,
        )
        for idx, (feat, contrib, rcode) in enumerate(contributions[:4])
    ]
    snap_obj = RiskSnapshotWeekly(
        child_id=child.child_id,
        week=_iso_week_str(asof),
        tier=tier,
        l2_flags=l2_flags,
    )

    alert_obj: Optional[Alert] = None
    action_obj: Optional[Action] = None
    now_utc = datetime.now(timezone.utc)
    if tier in ("YELLOW", "RED") and not child.is_scripted and not child.is_practice:
        alert_id = f"alrt_{child.child_id}_{asof.isoformat()}"
        alert_obj = Alert(
            alert_id=alert_id,
            child_id=child.child_id,
            created=now_utc,
            type=l2_flags[0] if l2_flags else l1,
            tier=tier,
        )
        action_id = f"act_{child.child_id}_{asof.isoformat()}"
        action_obj = Action(
            action_id=action_id,
            child_id=child.child_id,
            created=now_utc,
            trigger=l2_flags[0] if l2_flags else l1,
            tier=tier,
            action_code=action_code,
            due=asof + timedelta(days=3 if tier == "RED" else 7),
            status="OPEN",
            client_uuid=str(uuid.uuid5(uuid.NAMESPACE_DNS, f"action:{action_id}")),
            updated_at=now_utc,
            version=1,
        )

    if latest is not None:
        latest.l1_class = l1
        latest.tier = tier

    return risk_obj, reason_objs, snap_obj, alert_obj, action_obj, latest


def evaluate_child_risk(
    db: Session,
    child_id: str,
    asof: date,
    persist: bool = True,
) -> tuple[Risk, list[RiskReason]]:
    """Evaluate L1/L2/L3 risk and explainability reasons for a single child."""
    child = db.get(Child, child_id)
    if child is None:
        raise ValueError(f"Child not found: {child_id}")

    measurements = (
        db.query(Measurement)
        .filter(
            Measurement.child_id == child_id,
            Measurement.deleted_at.is_(None),
            Measurement.date <= asof,
        )
        .order_by(Measurement.date.asc())
        .all()
    )
    thr_rows = (
        db.query(Thr)
        .filter(Thr.child_id == child_id)
        .order_by(Thr.period.asc())
        .all()
    )
    closed_dates = {
        cd.date
        for cd in db.query(CentreDay)
        .filter(CentreDay.ward_id == child.ward_id, CentreDay.open.is_(False))
        .all()
    }
    att_rows = (
        db.query(Attendance)
        .filter(
            Attendance.child_id == child_id,
            Attendance.deleted_at.is_(None),
            Attendance.date <= asof,
        )
        .order_by(Attendance.date.desc())
        .limit(10)
        .all()
    )
    overdue_vaccines = (
        db.query(Immunisation)
        .filter(
            Immunisation.child_id == child_id,
            Immunisation.deleted_at.is_(None),
            Immunisation.status == "OVERDUE",
        )
        .count()
    )
    cutoff_30 = asof - timedelta(days=30)
    recent_illnesses = (
        db.query(Illness)
        .filter(
            Illness.child_id == child_id,
            Illness.deleted_at.is_(None),
            Illness.start >= cutoff_30,
            Illness.start <= asof,
        )
        .all()
    )

    risk_new, reason_objs, snap_new, alert_new, action_new, _ = compute_child_risk_objects(
        child=child,
        measurements=measurements,
        thr_rows=thr_rows,
        closed_dates=closed_dates,
        att_rows=att_rows,
        overdue_vaccines=overdue_vaccines,
        recent_illnesses=recent_illnesses,
        asof=asof,
    )

    if persist:
        db.merge(risk_new)
        db.query(RiskReason).filter(
            RiskReason.child_id == child_id, RiskReason.asof == asof
        ).delete()
        db.add_all(reason_objs)
        db.merge(snap_new)
        if alert_new is not None and db.get(Alert, alert_new.alert_id) is None:
            db.add(alert_new)
        if action_new is not None and db.get(Action, action_new.action_id) is None:
            db.add(action_new)

    return risk_new, reason_objs
