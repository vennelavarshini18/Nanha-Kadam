"""L0 Data-Quality Guardian: plausibility checks, typo detection, and audit flags."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import Illness, Measurement, MeasurementAudit, Thr
from app.services.data_integrity import (
    contextual_gain_warning, india_timestamp, is_contextual_gain_candidate, latest_integrity_readings,
)


@dataclass
class L0Result:
    flags: list[str] = field(default_factory=list)
    blocking_errors: list[str] = field(default_factory=list)
    guardian_warnings: list[str] = field(default_factory=list)
    dq_audit_flags: list[str] = field(default_factory=list)
    data_quality_warnings: list[dict[str, str]] = field(default_factory=list)

    @property
    def has_blocking(self) -> bool:
        return bool(self.blocking_errors)

    @property
    def requires_confirmation(self) -> bool:
        return bool(self.guardian_warnings)


def muac_cm_to_band(muac_cm: float) -> str:
    if muac_cm < 11.5:
        return "RED"
    if muac_cm < 12.5:
        return "YELLOW"
    return "GREEN"


def check_measurement_l0(
    db: Session,
    child_id: str,
    entered_by: str,
    age_days: int,
    weight_kg: float,
    len_ht_cm: float,
    muac_cm: Optional[float],
    now_utc: datetime,
    muac_band: Optional[str] = None,
    *,
    before_reading: Optional[Measurement] = None,
    measurement_date: Optional[date] = None,
) -> L0Result:
    """Run L0 plausibility, delta, and supervisor DQ pattern checks."""
    res = L0Result()

    # 1. Hard range checks
    max_wt = 25.0 if age_days < 731 else 35.0
    if weight_kg < 1.0 or weight_kg > max_wt:
        res.flags.append("IMPOSSIBLE_WEIGHT")
        res.blocking_errors.append(f"वजन 1.0 से {max_wt:.1f} किग्रा के बीच होना चाहिए।")

    if len_ht_cm < 40.0 or len_ht_cm > 130.0:
        res.flags.append("IMPOSSIBLE_HEIGHT")
        res.blocking_errors.append("लंबाई/ऊंचाई 40.0 से 130.0 सेमी के बीच होनी चाहिए।")

    if muac_cm is not None and (muac_cm < 7.0 or muac_cm > 25.0):
        res.flags.append("IMPOSSIBLE_MUAC")
        res.blocking_errors.append("MUAC 7.0 से 25.0 सेमी के बीच होना चाहिए।")

    if muac_band is not None:
        if muac_cm is not None and 7.0 <= muac_cm <= 25.0:
            expected_band = muac_cm_to_band(muac_cm)
            if muac_band != expected_band:
                res.flags.append("MUAC_BAND_CONFLICT")
                res.guardian_warnings.append(
                    f"MUAC माप ({muac_cm} सेमी) और रंग पट्टी ({muac_band}) मेल नहीं खाते — कृपया दोबारा जांचें।"
                )
        elif muac_cm is None and muac_band == "RED":
            res.flags.append("MUAC_BAND_RED_CONFIRM")
            res.guardian_warnings.append(
                "MUAC लाल पट्टी दर्ज हुई है — फिर से नापें? क्या आपने सही नापा?"
            )

    # 2. Historical child trajectory checks (soft guardian prompts)
    history = (
        db.query(Measurement)
        .filter(Measurement.child_id == child_id, Measurement.deleted_at.is_(None))
        .order_by(Measurement.date.asc(), Measurement.measured_at.asc().nulls_first(), Measurement.meas_id.asc())
        .all()
    )
    if before_reading is not None:
        # Query order includes the ID to distinguish multiple measurements on the same day.
        index = next((i for i, row in enumerate(history) if row.meas_id == before_reading.meas_id), 0)
        history = history[:index]
    if history:
        last = history[-1]
        if len_ht_cm < float(last.len_ht_cm) - 0.5:
            res.flags.append("SHRINKING_HEIGHT")
            res.guardian_warnings.append(
                f"पिछली लंबाई ({last.len_ht_cm} सेमी) से कम दर्ज हुई है ({len_ht_cm} सेमी) — क्या आपने सही नापा?"
            )

        wt_diff = weight_kg - float(last.weight_kg)
        if wt_diff > 2.0:
            res.flags.append("IMPLAUSIBLE_GAIN")
            res.guardian_warnings.append(
                f"एक चक्र में वजन {wt_diff:.1f} किग्रा बढ़ा है — क्या आपने सही नापा?"
            )
        elif wt_diff < -1.5:
            res.flags.append("SUDDEN_DROP")
            res.guardian_warnings.append(
                f"वजन अचानक {abs(wt_diff):.1f} किग्रा घटा है — कृपया दोबारा जांचें।"
            )

        if len(history) >= 2 and round(weight_kg, 1) == round(float(last.weight_kg), 1) == round(float(history[-2].weight_kg), 1):
            res.flags.append("REPEATED_VALUE")
            res.dq_audit_flags.append("REPEATED_VALUE")

    day = measurement_date or india_timestamp(now_utc).date()
    usable_history = latest_integrity_readings(history, day)
    previous = usable_history[-1] if usable_history else None
    if not res.has_blocking and is_contextual_gain_candidate(day, weight_kg, previous):
        thr = db.query(Thr).filter(Thr.child_id == child_id, Thr.period <= day.strftime("%Y-%m")).all()
        illness = db.query(Illness).filter(
            Illness.child_id == child_id, Illness.deleted_at.is_(None), Illness.start <= day,
        ).all()
        advisory = contextual_gain_warning(day, weight_kg, previous, thr, illness)
        if advisory:
            res.data_quality_warnings.append(advisory)

    # 3. Worker-level DQ pattern checks (non-blocking, logged for supervisor DQ view)
    one_min_ago = now_utc - timedelta(minutes=1)
    same_min_count = (
        db.query(MeasurementAudit)
        .filter(
            MeasurementAudit.entered_by == entered_by,
            MeasurementAudit.entered_at >= one_min_ago,
        )
        .count()
    )
    if same_min_count >= 2:
        res.flags.append("SAME_MINUTE_BATCH")
        res.dq_audit_flags.append("SAME_MINUTE_BATCH")

    recent_audits = (
        db.query(Measurement.weight_kg)
        .join(MeasurementAudit, MeasurementAudit.meas_id == Measurement.meas_id)
        .filter(MeasurementAudit.entered_by == entered_by)
        .order_by(MeasurementAudit.entered_at.desc())
        .limit(9)
        .all()
    )
    if len(recent_audits) >= 5:
        weights = [round(weight_kg, 1)] + [round(float(r[0]), 1) for r in recent_audits]
        heaped = sum(1 for w in weights if round((w * 10) % 5) == 0)
        if heaped / len(weights) > 0.8:
            res.flags.append("TERMINAL_DIGIT_HEAPING")
            res.dq_audit_flags.append("TERMINAL_DIGIT_HEAPING")

    return res
