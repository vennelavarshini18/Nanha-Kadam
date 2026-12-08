"""F9: Server-side Data-Quality detectors and dq_events persistence."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import Measurement, MeasurementAudit, VhsndSession
from app.models.derived import DqEvent
from app.models.enums import DqEventType
from app.services.thresholds import ThresholdsConfig, load_thresholds


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def detect_heaping_share(values: list[float], min_n: int = 20, share_max: float = 0.40) -> Optional[float]:
    """Return max last-digit share if sample >= min_n and share > share_max, else None."""
    if len(values) < min_n:
        return None
    last_digits = [int(round(float(v) * 10)) % 10 for v in values]
    top_count = max(Counter(last_digits).values())
    share = round(top_count / len(last_digits), 4)
    return share if share > share_max else None


def common_weight_rounding_share(values: list[float], min_n: int) -> Optional[float]:
    """Return the combined .0/.5 share once enough measurements are available."""
    if len(values) < max(1, min_n):
        return None
    return sum(round(value * 10) % 5 == 0 for value in values) / len(values)


def is_live_vhsnd_measurement(meas: Measurement, live_session_ids: set[str]) -> bool:
    """Return True if measurement belongs to a LIVE VHSND session (exempt from bulk flag)."""
    if meas.entry_mode == "LIVE":
        return True
    if meas.session_id and meas.session_id in live_session_ids:
        return True
    return False


def run_dq_detectors(
    db: Session,
    ward_id: Optional[str] = None,
    cfg: Optional[ThresholdsConfig] = None,
) -> list[DqEvent]:
    """Run all 7 F9 DQ detectors idempotently and persist new DqEvent rows."""
    thresholds = cfg or load_thresholds()
    now_utc = datetime.now(timezone.utc)

    live_session_ids = {
        s.session_id
        for s in db.query(VhsndSession)
        .filter(VhsndSession.mode == "LIVE", VhsndSession.deleted_at.is_(None))
        .all()
    }

    meas_q = db.query(Measurement).filter(Measurement.deleted_at.is_(None))
    if ward_id:
        meas_q = meas_q.filter(Measurement.ward_id == ward_id)
    measurements = meas_q.order_by(
        Measurement.child_id.asc(),
        Measurement.date.asc(),
        Measurement.measured_at.asc(),
    ).all()

    meas_ids = [m.meas_id for m in measurements]
    audits_by_meas: dict[str, MeasurementAudit] = {}
    if meas_ids:
        for a in db.query(MeasurementAudit).filter(MeasurementAudit.meas_id.in_(meas_ids)).all():
            audits_by_meas[a.meas_id] = a

    candidates: list[DqEvent] = []
    history_by_child: dict[str, list[Measurement]] = {}
    weights_by_ward_user: dict[tuple[str, str], list[float]] = {}
    non_live_audits_by_user: dict[str, list[tuple[MeasurementAudit, Measurement]]] = {}

    for m in measurements:
        audit = audits_by_meas.get(m.meas_id)
        uid = audit.entered_by if audit else None
        det_ts = _to_utc(audit.entered_at) if audit else (_to_utc(m.measured_at) if m.measured_at else now_utc)
        w_id = m.ward_id or "ward_unknown"

        # 1. IMPOSSIBLE_VALUE
        max_wt = 25.0 if m.age_days < 731 else 35.0
        if (
            m.weight_kg < 1.0
            or m.weight_kg > max_wt
            or m.len_ht_cm < 40.0
            or m.len_ht_cm > 130.0
            or (m.muac_cm is not None and (m.muac_cm < 7.0 or m.muac_cm > 25.0))
        ):
            candidates.append(
                DqEvent(
                    dq_id=f"dq_imp_{m.meas_id}",
                    ward_id=w_id,
                    user_id=uid,
                    meas_id=m.meas_id,
                    type=DqEventType.IMPOSSIBLE_VALUE.value,
                    severity="HIGH",
                    source="L0",
                    detected_at=det_ts,
                    resolved=False,
                )
            )

        hist = history_by_child.setdefault(m.child_id, [])
        if hist:
            prev = hist[-1]
            # 2. IMPLAUSIBLE_GAIN
            wt_diff = float(m.weight_kg) - float(prev.weight_kg)
            if wt_diff > 2.0 or wt_diff < -1.5:
                candidates.append(
                    DqEvent(
                        dq_id=f"dq_gain_{m.meas_id}",
                        ward_id=w_id,
                        user_id=uid,
                        meas_id=m.meas_id,
                        type=DqEventType.IMPLAUSIBLE_GAIN.value,
                        severity="MED",
                        source="L0",
                        detected_at=det_ts,
                        resolved=False,
                    )
                )

            # 3. SHRINKING_HEIGHT
            if float(m.len_ht_cm) < float(prev.len_ht_cm) - 0.5:
                candidates.append(
                    DqEvent(
                        dq_id=f"dq_shrink_{m.meas_id}",
                        ward_id=w_id,
                        user_id=uid,
                        meas_id=m.meas_id,
                        type=DqEventType.SHRINKING_HEIGHT.value,
                        severity="MED",
                        source="L0",
                        detected_at=det_ts,
                        resolved=False,
                    )
                )

            # 4. REPEATED_VALUE (>= 3 consecutive identical weights to 0.1 kg)
            if (
                len(hist) >= 2
                and round(float(m.weight_kg), 1)
                == round(float(prev.weight_kg), 1)
                == round(float(hist[-2].weight_kg), 1)
            ):
                candidates.append(
                    DqEvent(
                        dq_id=f"dq_repeat_{m.meas_id}",
                        ward_id=w_id,
                        user_id=uid,
                        meas_id=m.meas_id,
                        type=DqEventType.REPEATED_VALUE.value,
                        severity="LOW",
                        source="L0",
                        detected_at=det_ts,
                        resolved=False,
                    )
                )

        hist.append(m)

        # 5. BACKFILL_ENTRY
        is_backfill_mode = m.entry_mode == "BACKFILL"
        gap_days = (det_ts.date() - m.date).days if audit else 0
        if is_backfill_mode or gap_days > thresholds.dq.backfill_gap_days:
            candidates.append(
                DqEvent(
                    dq_id=f"dq_backfill_{m.meas_id}",
                    ward_id=w_id,
                    user_id=uid,
                    meas_id=m.meas_id,
                    type=DqEventType.BACKFILL_ENTRY.value,
                    severity="LOW",
                    source="AUDIT",
                    detected_at=det_ts,
                    resolved=False,
                )
            )

        if uid:
            weights_by_ward_user.setdefault((w_id, uid), []).append(float(m.weight_kg))
            if audit is not None and not is_live_vhsnd_measurement(m, live_session_ids):
                non_live_audits_by_user.setdefault(uid, []).append((audit, m))

    # 6. HEAPING
    for (w_id, uid), wts in weights_by_ward_user.items():
        share = detect_heaping_share(
            wts,
            min_n=thresholds.dq.heaping_min_n,
            share_max=thresholds.dq.heaping_share_max,
        )
        if share is not None:
            candidates.append(
                DqEvent(
                    dq_id=f"dq_heap_{w_id}_{uid}",
                    ward_id=w_id,
                    user_id=uid,
                    meas_id=None,
                    type=DqEventType.HEAPING.value,
                    severity="MED",
                    source="AGGREGATE",
                    detected_at=now_utc,
                    resolved=False,
                )
            )

    # 7. BULK_ENTRY (non-LIVE VHSND entries within bulk_entry_window_s)
    window_s = thresholds.dq.bulk_entry_window_s
    min_bulk = thresholds.dq.bulk_entry_min
    for uid, pairs in non_live_audits_by_user.items():
        pairs.sort(key=lambda pair: _to_utc(pair[0].entered_at))
        left = 0
        for right in range(len(pairs)):
            while _to_utc(pairs[right][0].entered_at) - _to_utc(pairs[left][0].entered_at) > timedelta(seconds=window_s):
                left += 1
            if right - left + 1 >= min_bulk:
                anchor_audit, anchor_meas = pairs[right]
                candidates.append(
                    DqEvent(
                        dq_id=f"dq_bulk_{uid}_{int(_to_utc(anchor_audit.entered_at).timestamp())}",
                        ward_id=anchor_meas.ward_id or "ward_unknown",
                        user_id=uid,
                        meas_id=anchor_meas.meas_id,
                        type=DqEventType.BULK_ENTRY.value,
                        severity="LOW",
                        source="AUDIT",
                        detected_at=_to_utc(anchor_audit.entered_at),
                        resolved=False,
                    )
                )
                break

    created: list[DqEvent] = []
    for ev in candidates:
        if db.get(DqEvent, ev.dq_id) is None:
            db.add(ev)
            created.append(ev)
    if created:
        db.flush()
    return created
