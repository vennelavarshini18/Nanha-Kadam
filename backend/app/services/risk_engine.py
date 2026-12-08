"""L1–L4 clinical risk engine, WHO z-score scoring, and derived table computation."""

from __future__ import annotations

from collections.abc import Collection

import json
import math
import sys
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import select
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
    Facility,
    Illness,
    Immunisation,
    Measurement,
    MeasurementAudit,
    Referral,
    Risk,
    RiskReason,
    Thr,
    User,
    Ward,
)
from app.models.derived import DqEvent, WorkerImpactMonthly
from app.models.enums import ActionStatus, Role, Tier
from app.models.hero import RiskSnapshotWeekly
from app.services.data_integrity import contextual_gain_warning, latest_integrity_readings
from app.services.features import is_feature_enabled
from app.services.forecast import compute_z_forecast
from app.services.thresholds import load_recovery_thresholds, load_thresholds
from app.services.vaccines import evaluate_child_schedule

_ATTENDANCE_RATION_RULES = json.loads(
    (PROJECT_ROOT / "config" / "attendance_ration_rules.json").read_text(encoding="utf-8")
)

_TIER_RANK: dict[str, int] = {
    Tier.GREEN.value: 0,
    Tier.YELLOW.value: 1,
    Tier.RED.value: 2,
}


def apply_muac_band_fallback(
    l1_class: str,
    muac_cm: Optional[float],
    muac_band: Optional[str],
    age_months: float,
    muac_band_enabled: Optional[bool] = None,
) -> str:
    """Coarse L1 fallback when muac_cm is missing and F17 muac_band is enabled."""
    if muac_band_enabled is None:
        muac_band_enabled = is_feature_enabled("muac_band", default=False)
    if not muac_band_enabled or muac_cm is not None or not muac_band or age_months < 6:
        return l1_class
    if muac_band == "RED":
        return "SAM"
    if muac_band == "YELLOW" and l1_class == "NORMAL":
        return "MAM"
    return l1_class


def score_measurement_who(
    weight_kg: float,
    len_ht_cm: float,
    sex: str,
    age_days: int,
    meas_type: str,
    muac_cm: Optional[float],
    oedema: Optional[bool],
    muac_band: Optional[str] = None,
    muac_band_enabled: Optional[bool] = None,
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
    l1 = classify_l1(zw, muac_cm, bool(oedema), age_months)
    l1 = apply_muac_band_fallback(l1, muac_cm, muac_band, age_months, muac_band_enabled)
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
    vaccines_enabled: Optional[bool] = None,
    lethargy_enabled: Optional[bool] = None,
    update_measurement: bool = True,
    *,
    risk_history: Collection[Any] = (),
    referrals: Collection[Any] = (),
    dirty_ids: Collection[str] = (),
    immunisations: Collection[Immunisation] = (),
    historical_illnesses: Optional[Collection[Illness]] = None,
    include_recovery: bool = True,
) -> tuple[Risk, list[RiskReason], RiskSnapshotWeekly, Optional[Alert], Optional[Action], Optional[Measurement]]:
    """Pure in-memory risk computation (zero DB round-trips)."""
    latest = measurements[-1] if measurements else None
    age_days = max(1, (asof - child.dob).days)
    age_months = age_days / MONTH_DAYS
    band = _age_band(age_months)

    if latest is not None:
        zw = float(latest.z_wfh) if latest.z_wfh is not None else 0.0
        l1 = latest.l1_class or classify_l1(zw, latest.muac_cm, bool(latest.oedema), age_months)
        l1 = apply_muac_band_fallback(l1, latest.muac_cm, latest.muac_band, age_months)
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
    period_asof = asof.strftime("%Y-%m")
    for tr in sorted(thr_rows, key=lambda row: row.period):
        if tr.period > period_asof or (tr.collected_on is not None and tr.collected_on > asof):
            continue
        if tr.collected:
            thr_streak = 0
        elif tr.miss_reason and tr.miss_reason != "STOCKOUT":
            thr_streak += 1
    migrated = child.status == "MIGRATED_OUT" and (child.migrated_on is None or child.migrated_on <= asof)
    silent_dropoff = not migrated and thr_streak >= _ATTENDANCE_RATION_RULES["thr_min_family_misses"]

    # HCM Drop-Off: only open centre days count!
    open_att = [a for a in att_rows if a.date <= asof and a.date not in closed_dates]
    open_att.sort(key=lambda a: a.date, reverse=True)
    hcm_absent_recent = sum(
        1 for a in open_att[:_ATTENDANCE_RATION_RULES["hcm_open_record_window"]] if a.present is False
    )
    hcm_dropoff = (
        not migrated and age_months >= _ATTENDANCE_RATION_RULES["hcm_min_age_months"]
        and hcm_absent_recent >= _ATTENDANCE_RATION_RULES["hcm_min_absences"]
    )

    if vaccines_enabled is None:
        vaccines_enabled = is_feature_enabled("vaccines", default=True)
    missed_vaccine = bool(vaccines_enabled and overdue_vaccines >= 1)
    has_diarrhoea = any(i.type == "DIARRHOEA" for i in recent_illnesses)

    if lethargy_enabled is None:
        lethargy_enabled = is_feature_enabled("lethargy", default=True)
    thresholds = load_thresholds()
    lethargy_cutoff = asof - timedelta(days=thresholds.lethargy.lookback_days)
    lethargic_days_7d = sum(
        1
        for a in att_rows
        if a.lethargic and lethargy_cutoff <= a.date <= asof
    )
    lethargic_today = any(a.lethargic and a.date == asof for a in att_rows)
    muac_low = (
        latest is not None
        and latest.muac_cm is not None
        and float(latest.muac_cm) < thresholds.lethargy.muac_danger_cm
    )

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
    elif l1 == "MAM" or flatline or zw < -1.4 or p30 >= 0.38 or silent_dropoff or hcm_dropoff or missed_vaccine:
        tier = "YELLOW"
        if flatline:
            action_code = f"ACT_{band}_YELLOW_FLATLINE"
        elif silent_dropoff:
            action_code = f"ACT_{band}_YELLOW_THR_FOLLOWUP"
        elif hcm_dropoff:
            action_code = f"ACT_{band}_YELLOW_HCM_FOLLOWUP"
        elif missed_vaccine:
            action_code = f"ACT_{band}_YELLOW_MISSED_VACCINE"
        else:
            action_code = f"ACT_{band}_YELLOW_COUNSEL"
    else:
        tier = "GREEN"
        action_code = f"ACT_{band}_GREEN_ROUTINE"

    danger_sign = bool(
        lethargy_enabled
        and (
            lethargic_days_7d >= thresholds.lethargy.min_count_alone
            or (
                lethargic_days_7d >= 1
                and (tier in ("YELLOW", "RED") or len(recent_illnesses) > 0 or muac_low)
            )
        )
    )
    if danger_sign:
        l2_flags.append("DANGER_SIGN")
        contributions.append(("lethargic_today", 1.1, "LETHARGIC_TODAY"))
        # Strictly one-level-only elevation: GREEN -> YELLOW, YELLOW -> RED, RED -> RED
        if tier == "GREEN":
            tier = "YELLOW"
        elif tier == "YELLOW":
            tier = "RED"
        action_code = f"ACT_{band}_{tier}_DANGER_SIGN"
    elif lethargy_enabled and lethargic_today:
        contributions.append(("lethargic_today", 0.1, "LETHARGIC_TODAY"))

    recovery = None
    if include_recovery:
        recovery = _evaluate_recovery(
            child, measurements, thr_rows, closed_dates, att_rows, immunisations,
            historical_illnesses if historical_illnesses is not None else recent_illnesses,
            asof, tier, l1, l2_flags, p30, vaccines_enabled, lethargy_enabled,
            risk_history, referrals, dirty_ids,
        )
        if recovery["tier"] != tier:
            tier = recovery["tier"]
            action_code = f"ACT_{band}_RED_NRC_REFERRAL" if tier == "RED" else f"ACT_{band}_YELLOW_COUNSEL"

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
        tier_transition=recovery["tierTransition"] if recovery else None,
        recovery_gate_reason=recovery["recoveryGateReason"] if recovery else None,
        trigger=recovery["trigger"] if recovery else None,
    )
    if include_recovery and not child.is_practice:
        usable = latest_integrity_readings(measurements, asof)
        if len(usable) >= 2:
            reading, previous = usable[-1], usable[-2]
            illness = historical_illnesses if historical_illnesses is not None else recent_illnesses
            advisory = contextual_gain_warning(reading.date, reading.weight_kg, previous, thr_rows, illness)
            if advisory:
                risk_obj.data_quality_warnings = [advisory]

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
            type=risk_obj.trigger or (l2_flags[0] if l2_flags else l1),
            tier=tier,
        )
        action_id = f"act_{child.child_id}_{asof.isoformat()}"
        action_obj = Action(
            action_id=action_id,
            child_id=child.child_id,
            created=now_utc,
            trigger=risk_obj.trigger or (l2_flags[0] if l2_flags else l1),
            tier=tier,
            action_code=action_code,
            due=asof + timedelta(days=3 if tier == "RED" else 7),
            status="OPEN",
            client_uuid=str(uuid.uuid5(uuid.NAMESPACE_DNS, f"action:{action_id}")),
            updated_at=now_utc,
            version=1,
        )

    if latest is not None and update_measurement:
        latest.l1_class = l1
        latest.tier = tier

    return risk_obj, reason_objs, snap_obj, alert_obj, action_obj, latest


def evaluate_child_risk(
    db: Session,
    child_id: str,
    asof: date,
    persist: bool = True,
    *,
    remeasurement_ids: Collection[str] = (),
    refresh_history_only: bool = False,
    preserve_followups: bool = False,
    risk_history: Optional[Collection[Any]] = None,
    referrals: Optional[Collection[Any]] = None,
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
        .order_by(Measurement.date.asc(), Measurement.measured_at.asc().nulls_first(), Measurement.meas_id.asc())
        .all()
    )
    thr_rows = (
        db.query(Thr)
        .filter(Thr.child_id == child_id, Thr.period <= asof.strftime("%Y-%m"))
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
        .all()
    )
    vaccines_enabled = is_feature_enabled("vaccines", default=True)
    imm_rows = []
    if vaccines_enabled:
        imm_rows = (
            db.query(Immunisation)
            .filter(
                Immunisation.child_id == child_id,
                Immunisation.deleted_at.is_(None),
            )
            .all()
        )
        schedule_items = evaluate_child_schedule(child.dob, imm_rows, asof)
        overdue_vaccines = sum(1 for item in schedule_items if item["status"] == "OVERDUE")
    else:
        overdue_vaccines = 0
    cutoff_30 = asof - timedelta(days=30)
    historical_illnesses = (
        db.query(Illness)
        .filter(
            Illness.child_id == child_id,
            Illness.deleted_at.is_(None),
            Illness.start <= asof,
        )
        .all()
    )
    if risk_history is None:
        cutoff = Risk.asof < asof if refresh_history_only or preserve_followups else Risk.asof <= asof
        risk_history = db.query(Risk).filter(Risk.child_id == child_id, cutoff).all()
    if referrals is None:
        referrals = [
            {"child_id": row.child_id, "created": row.created, "status": row.status,
             "updated_at": row.updated_at, "admitted_on": row.admitted_on, "discharged_on": row.discharged_on,
             "facility_type": facility_type, "facility_id": row.facility_id}
            for row, facility_type in db.query(Referral, Facility.type)
            .outerjoin(Facility, Facility.facility_id == Referral.facility_id)
            .filter(Referral.child_id == child_id, Referral.deleted_at.is_(None)).all()
        ]
    dirty_ids = _recovery_dirty_measurement_ids(db, measurements, asof)

    risk_new, reason_objs, snap_new, alert_new, action_new, _ = compute_child_risk_objects(
        child=child,
        measurements=measurements,
        thr_rows=thr_rows,
        closed_dates=closed_dates,
        att_rows=att_rows,
        overdue_vaccines=overdue_vaccines,
        recent_illnesses=[row for row in historical_illnesses if row.start >= cutoff_30],
        asof=asof,
        vaccines_enabled=vaccines_enabled,
        update_measurement=not (refresh_history_only or preserve_followups),
        risk_history=risk_history,
        referrals=referrals,
        dirty_ids=dirty_ids,
        immunisations=imm_rows,
        historical_illnesses=historical_illnesses,
    )

    if is_feature_enabled("forecast", default=True):
        clean_pts = [
            (m.date, float(m.z_wfh))
            for m in measurements
            if m.meas_id not in dirty_ids and m.z_wfh is not None
        ]
        fc = compute_z_forecast(clean_pts, asof)
        if fc is not None:
            risk_new.forecast_weeks_low = float(fc.weeks_low)
            risk_new.forecast_weeks_high = float(fc.weeks_high)

    def persist_snapshot() -> None:
        db.merge(risk_new)
        db.query(RiskReason).filter(
            RiskReason.child_id == child_id, RiskReason.asof == asof
        ).delete()
        db.add_all(reason_objs)
        db.merge(snap_new)

    if persist and refresh_history_only:
        persist_snapshot()
    elif persist:
        now_utc = datetime.now(timezone.utc)
        existing_risk_today = db.get(Risk, (child_id, asof))
        prior_risk = db.query(Risk).filter(Risk.child_id == child_id, Risk.asof < asof).order_by(Risk.asof.desc()).first()

        # A completed intervention can leave follow-up pending until a new measurement improves the tier.
        followup_statuses = [ActionStatus.OPEN.value, ActionStatus.ESCALATED.value]
        if measurements and measurements[-1].meas_id in remeasurement_ids:
            followup_statuses.append(ActionStatus.DONE.value)
        open_actions = (
            db.query(Action)
            .filter(
                Action.child_id == child_id,
                Action.status.in_(followup_statuses),
                Action.deleted_at.is_(None),
                Action.override_not_applicable.is_(False),
            )
            .all()
        )
        new_rank = _TIER_RANK.get(risk_new.tier, 0)
        closed_yellow_action = False
        on_time_closed = 0
        remaining_open_tiers: set[str] = set()

        for act in open_actions:
            act_rank = _TIER_RANK.get(act.tier, 0)
            if new_rank < act_rank and not preserve_followups:
                was_open = act.status == ActionStatus.OPEN.value
                act.status = ActionStatus.RE_MEASURED.value
                act.resolved_at = now_utc
                act.updated_at = now_utc
                act.version = (act.version or 1) + 1
                if act.tier == Tier.YELLOW.value:
                    closed_yellow_action = True
                if was_open and asof <= act.due:
                    on_time_closed += 1
            else:
                if act.status == ActionStatus.OPEN.value:
                    remaining_open_tiers.add(act.tier)

        improved_yellow_to_green = risk_new.tier == Tier.GREEN.value and (
            closed_yellow_action
            or (
                prior_risk is not None
                and prior_risk.tier == Tier.YELLOW.value
                and (existing_risk_today is None or existing_risk_today.tier != Tier.GREEN.value)
            )
        )
        if not preserve_followups and (improved_yellow_to_green or on_time_closed > 0):
            _increment_worker_impact(
                db=db,
                ward_id=child.ward_id,
                month_date=asof,
                yellow_to_green_delta=1 if improved_yellow_to_green else 0,
                on_time_delta=on_time_closed,
            )

        persist_snapshot()
        if child.status != "MIGRATED_OUT" and alert_new is not None and db.get(Alert, alert_new.alert_id) is None:
            db.add(alert_new)
        if (
            child.status != "MIGRATED_OUT"
            and action_new is not None
            and action_new.tier not in remaining_open_tiers
            and db.get(Action, action_new.action_id) is None
        ):
            db.add(action_new)

        db.flush()
        escalate_overdue_red_actions(db, asof=asof, child_id=child_id)

    return risk_new, reason_objs


def _get_ward_aww_user(db: Session, ward_id: Optional[str]) -> Optional[User]:
    if not ward_id:
        return None
    ward = db.get(Ward, ward_id)
    if ward and ward.aww_user_id:
        aww = db.get(User, ward.aww_user_id)
        if aww is not None:
            return aww
    return (
        db.query(User)
        .filter(User.role == Role.AWW.value, User.ward_id == ward_id)
        .order_by(User.user_id.asc())
        .first()
    )


def _increment_worker_impact(
    db: Session,
    ward_id: Optional[str],
    month_date: date,
    yellow_to_green_delta: int = 0,
    on_time_delta: int = 0,
) -> Optional[WorkerImpactMonthly]:
    aww = _get_ward_aww_user(db, ward_id)
    if aww is None:
        return None
    month_str = f"{month_date.year:04d}-{month_date.month:02d}"
    impact = db.get(WorkerImpactMonthly, (aww.user_id, month_str))
    if impact is None:
        impact = WorkerImpactMonthly(
            user_id=aww.user_id,
            month=month_str,
            yellow_to_green=0,
            on_time_actions=0,
        )
        db.add(impact)
    impact.yellow_to_green = (impact.yellow_to_green or 0) + yellow_to_green_delta
    impact.on_time_actions = (impact.on_time_actions or 0) + on_time_delta
    return impact


def mark_action_done(
    db: Session,
    action: Action,
    ward_id: Optional[str],
    now_utc: Optional[datetime] = None,
    *,
    actor_id: Optional[str] = None,
    override_reason: Optional[str] = None,
    override_note: Optional[str] = None,
) -> Action:
    """Mark an action as DONE and record on-time worker impact if completed by due date."""
    ts = now_utc or datetime.now(timezone.utc)
    previous_status = action.status
    if previous_status == ActionStatus.RE_MEASURED.value or (
        previous_status == ActionStatus.DONE.value and action.resolved_at is not None
    ):
        return action

    action.status = ActionStatus.DONE.value
    action.resolved_at = ts
    action.updated_at = ts
    action.received_at = datetime.now(timezone.utc)
    action.version = (action.version or 1) + 1
    if override_reason:
        action.override_not_applicable = True
        action.override_reason = override_reason
        action.override_note = override_note
        action.override_by = actor_id
        action.override_at = ts

    completion_date = ts.astimezone(ZoneInfo("Asia/Kolkata")).date()
    if not override_reason and previous_status == ActionStatus.OPEN.value and completion_date <= action.due:
        _increment_worker_impact(
            db=db,
            ward_id=ward_id,
            month_date=completion_date,
            on_time_delta=1,
        )
    return action


def escalate_overdue_red_actions(
    db: Session,
    asof: Optional[date] = None,
    child_id: Optional[str] = None,
    *,
    ward_id: Optional[str] = None,
) -> list[Action]:
    """Escalate overdue OPEN RED actions (due < today) to ESCALATED for MUKHYA_SEVIKA."""
    today = asof or datetime.now(timezone.utc).date()
    now_utc = datetime.now(timezone.utc)

    q = db.query(Action).filter(
        Action.status == ActionStatus.OPEN.value,
        Action.tier == Tier.RED.value,
        Action.due < today,
        Action.deleted_at.is_(None),
        Action.child_id.in_(select(Child.child_id).where(Child.status.is_distinct_from("MIGRATED_OUT"))),
    )
    if child_id is not None:
        q = q.filter(Action.child_id == child_id)
    if ward_id is not None:
        q = q.filter(Action.child_id.in_(
            select(Child.child_id).where(Child.ward_id == ward_id, Child.deleted_at.is_(None))
        ))

    overdue_actions = q.all()
    if not overdue_actions:
        return []

    supervisor = (
        db.query(User)
        .filter(User.role == Role.MUKHYA_SEVIKA.value)
        .order_by(User.user_id.asc())
        .first()
    )

    escalated_child_ids: set[str] = set()
    for act in overdue_actions:
        act.status = ActionStatus.ESCALATED.value
        act.updated_at = now_utc
        act.version = (act.version or 1) + 1
        escalated_child_ids.add(act.child_id)

    if supervisor is not None and escalated_child_ids:
        alerts = (
            db.query(Alert)
            .filter(
                Alert.child_id.in_(escalated_child_ids),
                Alert.tier == Tier.RED.value,
                Alert.escalated_to.is_(None),
            )
            .all()
        )
        for alert in alerts:
            alert.escalated_to = supervisor.user_id

    return overdue_actions


def merge_layered_tier(
    l1_class: str,
    l2_flags: Optional[list[str]] = None,
    p30: float = 0.0,
    p60: float = 0.0,
) -> str:
    """Layered Authority tier merge matching frontend riskEngine.js::mergeLayeredTier."""
    from app.services.whatif import load_compact_model

    flags = l2_flags or []
    floor = "RED" if l1_class == "SAM" else ("YELLOW" if l1_class == "MAM" else "GREEN")
    tier = floor

    def _raise(candidate: str) -> None:
        nonlocal tier
        if _TIER_RANK[candidate] > _TIER_RANK[tier]:
            tier = candidate

    if any(f in flags for f in ("FLATLINE", "SILENT_DROPOFF", "HCM_DROPOFF", "MISSED_VACCINE")):
        _raise("YELLOW")

    th = load_compact_model().get("thresholds", {"p30_yellow": 0.2, "p30_red": 0.55, "p60_yellow": 0.25, "p60_red": 0.6})
    if p30 >= float(th["p30_red"]) or p60 >= float(th["p60_red"]):
        _raise("RED")
    elif p30 >= float(th["p30_yellow"]) or p60 >= float(th["p60_yellow"]):
        _raise("YELLOW")

    if "DANGER_SIGN" in flags:
        if tier == "GREEN":
            tier = "YELLOW"
        elif tier == "YELLOW":
            tier = "RED"

    return tier


_RECOVERY_MESSAGES = json.loads((PROJECT_ROOT / "content" / "recovery_messages.json").read_text(encoding="utf-8"))


def _recovery_day(value: Any) -> Optional[date]:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            pass
    return None


def _recovery_field(row: Any, key: str, default: Any = None) -> Any:
    return row.get(key, default) if isinstance(row, dict) else getattr(row, key, default)


def _usable_recovery_record(row: Any, child_id: Optional[str]) -> bool:
    return row is not None and not any(
        _recovery_field(row, flag) for flag in ("deleted_at", "dq_flagged", "is_practice")
    ) and (not child_id or _recovery_field(row, "child_id") in (None, "", child_id))


def _within_recovery_window(asof: date, day: Optional[date], days: int) -> bool:
    return day is not None and 0 <= (asof - day).days <= days


def _recovery_referral_evidence(referrals, asof: date, red_since: Optional[date], window: int) -> tuple[bool, bool]:
    recent_nrc = False
    discharged = False
    for row in referrals:
        facility = str(_recovery_field(row, "facility_type") or _recovery_field(row, "facility_id") or "NRC")
        facility_codes = facility.upper().split("_")
        nrc = "NRC" in facility_codes
        if not nrc and "PHC" not in facility_codes:
            continue
        created = _recovery_day(_recovery_field(row, "created") or _recovery_field(row, "referred_at")
                                or _recovery_field(row, "date"))
        if created is None or created > asof:
            continue
        status = _recovery_field(row, "status")
        complete = status in ("DISCHARGED", "COMPLETED")
        if not complete and status not in ("GENERATED", "SENT", "ADMITTED", "ACTIVE", "OPEN"):
            continue
        end = _recovery_day(_recovery_field(row, "discharged_on") or _recovery_field(row, "status_at")
                            or _recovery_field(row, "updated_at")) if complete else None
        activity = _recovery_day(_recovery_field(row, "admitted_on"))
        known_on = _recovery_day(_recovery_field(row, "status_at") or _recovery_field(row, "updated_at"))
        valid_end = (end is not None and end >= created and (known_on is None or known_on <= asof)
                     and _within_recovery_window(asof, end, window))
        if nrc and (_within_recovery_window(asof, created, window) or valid_end
                    or (activity is not None and activity >= created and _within_recovery_window(asof, activity, window))):
            recent_nrc = True
        if valid_end and (red_since is None or end >= red_since):
            discharged = True
    return recent_nrc, discharged


def _finite_recovery_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _passes_recovery_reading(visit: Optional[dict], tier: str, rules: dict, cutoffs: dict) -> bool:
    if not _usable_recovery_record(visit, None) or not visit["clean"] or visit.get("oedema") is not False:
        return False
    is_red = tier == "RED"
    prefix = "red" if is_red else "yellow"
    z, muac = visit.get("z_wfh"), visit.get("muac_cm")
    if not _finite_recovery_number(z) or z < rules[f"{prefix}_exit_z"]:
        return False
    if visit["age_months"] >= 6 and muac is not None and (
        not _finite_recovery_number(muac) or muac < rules[f"{prefix}_exit_muac_cm"]
    ):
        return False
    if is_red:
        return not visit.get("danger") and not visit.get("severe_illness")
    return visit["l1_class"] == "NORMAL" and not visit["l2_flags"] and visit["p30"] < cutoffs["p30_yellow"]


def _recovery_confirmation(current, previous, tier, rules, cutoffs) -> bool:
    if not _passes_recovery_reading(previous, tier, rules, cutoffs):
        return False
    measured = _recovery_day(current["measured_on"])
    earlier = _recovery_day(previous["measured_on"])
    weight, before = current.get("weight_kg"), previous.get("weight_kg")
    days = rules["red_confirm_days"] if tier == "RED" else rules["yellow_confirm_days"]
    return bool(
        measured and earlier and (measured - earlier).days >= days
        and _finite_recovery_number(weight) and _finite_recovery_number(before)
        and weight - before + 1e-9 >= rules["min_recovery_gain_kg"]
    )


def _recovery_result(tier: str, transition: str = "STEADY", reason: Optional[str] = None,
                     trigger: Optional[str] = None) -> dict[str, Any]:
    return {
        "tier": tier,
        "tierTransition": transition,
        "recoveryGateReason": _RECOVERY_MESSAGES[reason] if reason else None,
        "trigger": trigger,
    }


def apply_recovery_hysteresis(
    current: dict[str, Any],
    visits: Collection[dict[str, Any]] = (),
    risk_history: Collection[Any] = (),
    referrals: Collection[Any] = (),
    kalman_enabled: bool = False,
) -> dict[str, Any]:
    """Apply the shared tier rules to dated assessment and referral evidence."""
    from app.services.whatif import load_compact_model

    rules = load_recovery_thresholds()
    cutoffs = load_compact_model()["thresholds"]
    asof = _recovery_day(current["date"])
    child_id = current.get("child_id")
    history = []
    for row in risk_history:
        if not _usable_recovery_record(row, child_id) or _recovery_field(row, "tier") not in _TIER_RANK:
            continue
        day = _recovery_day(_recovery_field(row, "asof") or _recovery_field(row, "date"))
        if day is not None and day <= asof:
            history.append((day, row))
    history.sort(key=lambda pair: pair[0])
    scoped_referrals = [row for row in referrals if _usable_recovery_record(row, child_id)]
    danger_days = [day for day, row in history if "DANGER_SIGN" in (_recovery_field(row, "l2_flags") or ())]
    prior = last_red = red_since = yellow_since = None
    post_sam = False

    def remember(tier, day, trigger):
        nonlocal prior, last_red, red_since, yellow_since, post_sam
        if tier == "RED":
            if prior != "RED":
                red_since = day
            last_red = day
            post_sam = True
        elif tier == "YELLOW" and (prior != "YELLOW" or (not post_sam and trigger and trigger.startswith("POST_SAM"))):
            yellow_since = day
            post_sam = prior == "RED" or bool(trigger and trigger.startswith("POST_SAM"))
        elif tier == "GREEN":
            post_sam = False
        prior = tier

    def review(visit, previous):
        day = _recovery_day(visit["date"])
        floor = {"SAM": "RED", "MAM": "YELLOW"}.get(visit["l1_class"], "GREEN")
        base = max((floor, visit["tier"]), key=_TIER_RANK.__getitem__)
        recent_nrc, discharged = _recovery_referral_evidence(
            scoped_referrals, day, red_since, rules["post_sam_window_days"],
        )
        in_window = recent_nrc or _within_recovery_window(day, last_red, rules["post_sam_window_days"])
        def with_danger(reading):
            if not reading:
                return None
            danger = reading.get("danger") or "DANGER_SIGN" in reading["l2_flags"] or any(
                _within_recovery_window(_recovery_day(reading["date"]), observed, load_thresholds().lethargy.lookback_days)
                for observed in danger_days
            )
            return {**reading, "danger": danger}

        clinical_visit = with_danger(visit)

        def trend_blocks(cutoff):
            return kalman_enabled and (
                (visit.get("velocity_z") or 0) < 0 or (visit.get("p30_upper") or 0) >= cutoff
            )

        escalated = prior is not None and _TIER_RANK[base] > _TIER_RANK[prior]
        if base == "RED" or escalated:
            return _recovery_result(base, "ESCALATED" if escalated else "STEADY")
        if prior == "RED":
            if not _passes_recovery_reading(clinical_visit, "RED", rules, cutoffs):
                return _recovery_result("RED", "HELD_RECOVERY", "red_reading")
            if trend_blocks(cutoffs["p30_red"]):
                return _recovery_result("RED", "HELD_RECOVERY", "uncertainty")
            if previous and previous.get("oedema") is True:
                measured, earlier = _recovery_day(visit["measured_on"]), _recovery_day(previous["measured_on"])
                confirmed = measured and earlier and measured > earlier
            else:
                confirmed = discharged or _recovery_confirmation(clinical_visit, with_danger(previous), "RED", rules, cutoffs)
            if confirmed:
                return _recovery_result("YELLOW", "STEP_DOWN", "post_sam_monitoring", "POST_SAM_MONITORING")
            return _recovery_result("RED", "HELD_RECOVERY", "red_confirmation")
        if base == "YELLOW":
            if post_sam or in_window:
                return _recovery_result("YELLOW", "HELD_RECOVERY", "post_sam_monitoring", "POST_SAM_MONITORING")
            return _recovery_result("YELLOW")
        if in_window:
            return _recovery_result("YELLOW", "HELD_RECOVERY", "post_sam_window", "POST_SAM_STEPDOWN")
        if prior != "YELLOW":
            return _recovery_result("GREEN")
        monitor_trigger = "POST_SAM_MONITORING" if post_sam else None
        if not _passes_recovery_reading(clinical_visit, "YELLOW", rules, cutoffs):
            return _recovery_result("YELLOW", "HELD_RECOVERY", "yellow_reading", monitor_trigger)
        if trend_blocks(cutoffs["p30_yellow"]):
            return _recovery_result("YELLOW", "HELD_RECOVERY", "uncertainty", monitor_trigger)
        if not _recovery_confirmation(clinical_visit, previous, "YELLOW", rules, cutoffs) or (
            post_sam and _recovery_day(previous["measured_on"]) < yellow_since
        ):
            return _recovery_result("YELLOW", "HELD_RECOVERY", "yellow_confirmation", monitor_trigger)
        return _recovery_result("GREEN", "RECOVERED", "recovered")

    last_saved = None
    for day, row in history:
        tier = _recovery_field(row, "tier")
        if day == asof and (tier == "GREEN" or (
            tier == "YELLOW" and (prior == "RED" or _recovery_field(row, "tier_transition") == "STEP_DOWN")
        )):
            continue
        if tier == "GREEN" and _within_recovery_window(day, last_red, rules["post_sam_window_days"]):
            tier = "YELLOW"
        remember(tier, day, _recovery_field(row, "trigger"))
        last_saved = day

    previous = None
    clean_visits = [
        (day, visit) for visit in visits
        if _usable_recovery_record(visit, child_id) and visit["clean"]
        and (day := _recovery_day(visit["date"])) is not None and day <= asof
    ]
    for day, visit in sorted(clean_visits, key=lambda pair: pair[0]):
        if (last_saved is None or day > last_saved) and _within_recovery_window(asof, day, rules["post_sam_window_days"]):
            assessment = review(visit, previous)
            remember(assessment["tier"], day, assessment["trigger"])
        if "DANGER_SIGN" in visit["l2_flags"]:
            danger_days.append(day)
        previous = visit
    return review(current, previous)


def _recovery_dirty_measurement_ids(db: Session, measurements: list[Measurement], asof: date) -> set[str]:
    ids = [row.meas_id for row in measurements]
    if not ids:
        return set()
    dirty = {
        row.meas_id for row in db.query(MeasurementAudit)
        .filter(MeasurementAudit.meas_id.in_(ids), MeasurementAudit.accepted.is_(False)).all()
        if _recovery_day(row.entered_at) <= asof
    }
    dirty.update(
        row.meas_id for row in db.query(DqEvent)
        .filter(DqEvent.meas_id.in_(ids), DqEvent.resolved.is_(False),
                DqEvent.type.in_(["IMPOSSIBLE_VALUE", "SHRINKING_HEIGHT", "IMPLAUSIBLE_GAIN"])).all()
        if row.meas_id
    )
    return dirty


def _evaluate_recovery(
    child, measurements, thr_rows, closed_dates, att_rows, immunisations, illnesses,
    asof, tier, l1, l2_flags, p30, vaccines_enabled, lethargy_enabled, risk_history, referrals, dirty_ids,
):
    from app.services.whatif import load_compact_model
    from ml.kalman_growth import conformal_interval, kalman_trajectory

    rules = load_recovery_thresholds()
    lookback = load_thresholds().forecast.lookback_days
    kalman_enabled = is_feature_enabled("kalman_growth", default=False)
    conformal = load_compact_model().get("conformal", {})
    q30 = conformal.get("q_30d", conformal.get("q30", 0.08))
    clean = [
        row for row in measurements
        if row.date <= asof and row.meas_id not in dirty_ids and _usable_recovery_record(row, child.child_id)
    ]
    latest = measurements[-1] if measurements else None
    dirty_days = {row.date for row in measurements if row.meas_id in dirty_ids or getattr(row, "dq_flagged", False)}
    risk_history = [row for row in risk_history if _recovery_day(_recovery_field(row, "asof")) not in dirty_days]

    def snapshot(row, day, history, tier, l1, flags, probability):
        velocity = None
        if kalman_enabled:
            points = [
                (m.date, float(m.z_wfh)) for m in history
                if _within_recovery_window(day, m.date, lookback) and _finite_recovery_number(m.z_wfh)
            ]
            if points:
                velocity = kalman_trajectory(
                    [(d - points[0][0]).days for d, _ in points], [z for _, z in points],
                )["velocity_per_day"]
        return {
            "date": day,
            "child_id": child.child_id,
            "measured_on": row.date if row else None,
            "clean": row is not None and row in history,
            "age_months": (row.age_months if row.age_months is not None else row.age_days / MONTH_DAYS) if row else 0,
            "weight_kg": row.weight_kg if row else None,
            "z_wfh": row.z_wfh if row else None,
            "muac_cm": row.muac_cm if row else None,
            "oedema": row.oedema if row else None,
            "tier": tier,
            "l1_class": l1,
            "l2_flags": flags,
            "p30": probability,
            "p30_upper": conformal_interval(probability, q30)[1],
            "velocity_z": velocity,
            "severe_illness": any(
                _usable_recovery_record(ill, child.child_id) and ill.severity == "SEVERE"
                and ill.start <= day and (day - (ill.end or ill.start)).days <= rules["severe_illness_days"]
                for ill in illnesses
            ),
        }

    prior_rows = [row for row in clean if row is not latest]
    # Include one visit before the window for the pair comparison, but never replay its tier.
    first_recent = next(
        (i for i, row in enumerate(prior_rows) if _within_recovery_window(asof, row.date, rules["post_sam_window_days"])),
        len(prior_rows),
    )
    visits = []
    for i in range(max(0, first_recent - 1), len(prior_rows)):
        row = prior_rows[i]
        day = row.date
        history = prior_rows[:i + 1]
        overdue = sum(
            item["status"] == "OVERDUE" for item in evaluate_child_schedule(child.dob, immunisations, day)
        ) if vaccines_enabled and immunisations else 0
        prior_risk, *_ = compute_child_risk_objects(
            child, history, thr_rows, closed_dates, att_rows, overdue,
            [ill for ill in illnesses if _usable_recovery_record(ill, child.child_id)
             and _within_recovery_window(day, ill.start, 30)],
            day, vaccines_enabled, lethargy_enabled, update_measurement=False, include_recovery=False,
        )
        visits.append(snapshot(row, day, history, prior_risk.tier, prior_risk.l1_class, prior_risk.l2_flags, prior_risk.p30))

    return apply_recovery_hysteresis(
        snapshot(latest, asof, clean, tier, l1, l2_flags, p30), visits, risk_history, referrals, kalman_enabled,
    )
