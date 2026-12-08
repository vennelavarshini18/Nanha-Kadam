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
    Illness,
    Immunisation,
    Measurement,
    MeasurementAudit,
    Risk,
    RiskReason,
    Thr,
    User,
    Ward,
)
from app.models.derived import DqEvent, WorkerImpactMonthly
from app.models.enums import ActionStatus, Role, Tier
from app.models.hero import RiskSnapshotWeekly
from app.services.features import is_feature_enabled
from app.services.forecast import compute_z_forecast
from app.services.thresholds import load_thresholds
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
        vaccines_enabled=vaccines_enabled,
        update_measurement=not (refresh_history_only or preserve_followups),
    )

    if is_feature_enabled("forecast", default=True):
        meas_ids = [m.meas_id for m in measurements]
        dirty_ids: set[str] = set()
        if meas_ids:
            dirty_ids.update(
                a.meas_id
                for a in db.query(MeasurementAudit)
                .filter(MeasurementAudit.meas_id.in_(meas_ids), MeasurementAudit.accepted.is_(False))
                .all()
            )
            dirty_ids.update(
                d.meas_id
                for d in db.query(DqEvent)
                .filter(
                    DqEvent.meas_id.in_(meas_ids),
                    DqEvent.resolved.is_(False),
                    DqEvent.type.in_(["IMPOSSIBLE_VALUE", "SHRINKING_HEIGHT", "IMPLAUSIBLE_GAIN"]),
                )
                .all()
                if d.meas_id
            )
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
        prior_risk = (
            db.query(Risk)
            .filter(Risk.child_id == child_id, Risk.asof < asof)
            .order_by(Risk.asof.desc())
            .first()
        )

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
