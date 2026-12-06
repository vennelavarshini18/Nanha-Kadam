"""F8: Non-punitive Worker Readiness Tracker rules and persistence."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import Action, Child, MeasurementAudit, TrainingProgress, User
from app.models.derived import DqEvent, ReadinessStatus
from app.models.enums import ActionStatus, ReadinessState
from app.services.thresholds import ThresholdsConfig, load_thresholds

ENCOURAGEMENT_HI: dict[str, str] = {
    ReadinessState.FIELD_READY.value: "आप तैयार हैं ✓",
    ReadinessState.IN_TRAINING.value: "अभ्यास जारी रखें — आप सीख रही हैं",
    ReadinessState.NEEDS_SUPPORT.value: "सहायता उपलब्ध है — सुपरवाइज़र से जुड़ें",
}

ENCOURAGEMENT_EN: dict[str, str] = {
    ReadinessState.FIELD_READY.value: "You are field ready ✓",
    ReadinessState.IN_TRAINING.value: "Training in progress — keep practising",
    ReadinessState.NEEDS_SUPPORT.value: "Coaching support available",
}


def compute_worker_readiness(
    abhyas_completed: bool,
    modules_completed: int = 0,
    dq_flag_rate: float = 0.0,
    total_measurements: int = 0,
    days_since_active: Optional[int] = None,
    open_actions_over_7d: int = 0,
    cfg: Optional[ThresholdsConfig] = None,
) -> tuple[str, list[str]]:
    """Pure, non-punitive readiness classification returning (status, coaching_suggestions)."""
    thresholds = cfg or load_thresholds()

    if not abhyas_completed and modules_completed == 0:
        return ReadinessState.IN_TRAINING.value, [
            "अभ्यास मॉड्यूल पूरा करने के लिए समय दें"
        ]
    if not abhyas_completed:
        return ReadinessState.IN_TRAINING.value, [
            "अभ्यास के शेष प्रकरण पूरे करें"
        ]

    suggestions: list[str] = []
    if (
        total_measurements >= thresholds.dq.min_measurements_for_rate
        and dq_flag_rate > thresholds.readiness.dq_flag_rate_support
    ):
        suggestions.append("कोचिंग सुझाव: माप-जांच और तराजू पढ़ने का अभ्यास दोहराएं")

    if (
        days_since_active is not None
        and days_since_active > thresholds.readiness.inactivity_days
    ):
        suggestions.append("कई दिनों से ऐप पर गतिविधि नहीं — सहायता के लिए संपर्क करें")

    if open_actions_over_7d >= 3:
        suggestions.append("कुछ लंबित कार्यों को पूरा करने में सहायता दें")

    if suggestions:
        return ReadinessState.NEEDS_SUPPORT.value, suggestions

    return ReadinessState.FIELD_READY.value, []


def evaluate_and_persist_readiness(
    db: Session,
    user: User,
    asof: Optional[date] = None,
    cfg: Optional[ThresholdsConfig] = None,
) -> tuple[str, list[str], int, int]:
    """Compute readiness for an AWW user, persist in readiness_status, and return summary."""
    eval_date = asof or datetime.now(timezone.utc).date()
    thresholds = cfg or load_thresholds()

    tp_rows = (
        db.query(TrainingProgress)
        .filter(TrainingProgress.user_id == user.user_id)
        .all()
    )
    modules_seen: dict[str, TrainingProgress] = {}
    for tp in tp_rows:
        modules_seen[tp.module] = tp
    modules_total = len(modules_seen)
    modules_completed = sum(1 for tp in modules_seen.values() if tp.status == "COMPLETED")

    audits = (
        db.query(MeasurementAudit)
        .filter(MeasurementAudit.entered_by == user.user_id)
        .order_by(MeasurementAudit.entered_at.desc())
        .all()
    )
    total_meas = len(audits)
    dq_events_unresolved = (
        db.query(DqEvent)
        .filter(DqEvent.user_id == user.user_id, DqEvent.resolved.is_(False))
        .count()
    )
    flagged_audits = sum(1 for a in audits if a.guardian_msg)
    dq_rate = (
        max(flagged_audits, dq_events_unresolved) / total_meas
        if total_meas > 0
        else 0.0
    )

    days_since_active: Optional[int] = None
    if audits:
        last_dt = audits[0].entered_at.date()
        days_since_active = max(0, (eval_date - last_dt).days)

    cutoff_dt = datetime.combine(
        eval_date - timedelta(days=7),
        datetime.min.time(),
        tzinfo=timezone.utc,
    )
    open_over_7d = 0
    if user.ward_id:
        open_over_7d = (
            db.query(Action)
            .join(Child, Action.child_id == Child.child_id)
            .filter(
                Child.ward_id == user.ward_id,
                Action.deleted_at.is_(None),
                Action.status.in_([ActionStatus.OPEN.value, ActionStatus.ESCALATED.value]),
                Action.created < cutoff_dt,
            )
            .count()
        )

    status_val, suggestions = compute_worker_readiness(
        abhyas_completed=bool(user.abhyas_completed),
        modules_completed=modules_completed,
        dq_flag_rate=dq_rate,
        total_measurements=total_meas,
        days_since_active=days_since_active,
        open_actions_over_7d=open_over_7d,
        cfg=thresholds,
    )

    existing = db.get(ReadinessStatus, (user.user_id, eval_date))
    if existing is not None:
        existing.status = status_val
        existing.reasons_json = suggestions
    else:
        db.add(
            ReadinessStatus(
                user_id=user.user_id,
                asof=eval_date,
                status=status_val,
                reasons_json=suggestions,
            )
        )

    return status_val, suggestions, modules_total, modules_completed
