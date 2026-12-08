"""Read-only supervisor forensics and spot-check selection."""

from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from typing import Iterable, Optional

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models.core import Child, Illness, Measurement, MeasurementAudit, Risk, SupplyReport, Thr, ThrStock
from app.models.derived import DqEvent
from app.models.thr_lifecycle import ThrStockLedger
from app.services.data_integrity import (
    contextual_gain_warning, india_timestamp, integrity_message, latest_integrity_readings, rapid_entry_batches,
)
from app.services.dq_detectors import detect_heaping_share
from app.services.thresholds import load_thresholds
from app.services.thr_lifecycle import summarize_stock

def _uniform_growth(history: Iterable[list[Measurement]]) -> Optional[dict]:
    eligible = 0
    identical_increments: Counter = Counter()
    for readings in history:
        if len(readings) < 3:
            continue
        eligible += 1
        monthly = {row.date.year * 12 + row.date.month: Decimal(str(row.weight_kg)) for row in readings}
        if len(monthly) < 3:
            continue
        months = sorted(monthly)
        pairs = list(zip(months, months[1:]))
        if any(current - previous != 1 for previous, current in pairs):
            continue
        gains = {monthly[current] - monthly[previous] for previous, current in pairs}
        if len(gains) == 1:
            gain = gains.pop()
            if gain > 0:
                identical_increments[gain] += 1
    if not identical_increments:
        return None
    gain, count = min(identical_increments.items(), key=lambda row: (-row[1], row[0]))
    if count * 5 < eligible * 4:
        return None
    return dict(weight_increment_kg=float(gain), matching_children=count, eligible_children=eligible)


def _thr_mismatch(stock: Optional[ThrStock], handovers: list[Thr], open_stockout: bool) -> Optional[dict]:
    available = stock.opening_packets + stock.received if stock and stock.opening_packets is not None else None
    collected = [row for row in handovers if row.collected]
    recorded_packets = sum(row.packets_given or 0 for row in collected)
    distributed = max(stock.issued if stock else 0, recorded_packets)
    over_allocation = available is not None and distributed > available
    paper_full = (
        bool(handovers and len(collected) == len(handovers))
        or (available is not None and available > 0 and distributed >= available)
    )
    if over_allocation or (open_stockout and paper_full):
        return dict(allocated_packets=available, distributed_packets=distributed, open_stockout=open_stockout)
    return None


def _group_by_child(rows: Iterable) -> dict:
    result = defaultdict(list)
    for row in rows:
        result[row.child_id].append(row)
    return result


def _spot_reason(code: str) -> tuple[str, str]:
    reasons = {
        "GAIN_DESPITE_THR_ILLNESS": (
            "Check the weight alongside the illness and ration records.",
            "वजन के साथ बीमारी और राशन के रिकॉर्ड की जाँच करें।",
        ),
        "SHRINKING_HEIGHT": (
            "Recheck a length or height reading that fell from the prior visit.",
            "पिछली भेंट से कम दर्ज लंबाई या ऊँचाई को फिर से नापें।",
        ),
        "HEAPING": (
            "Recheck a reading with a frequently repeated final digit.",
            "जिस माप का आखिरी अंक बार-बार आया है, उसे दोबारा जाँचें।",
        ),
        "RED": ("Urgent follow-up", "तुरंत फॉलो-अप"),
        "YELLOW": ("Watch-tier follow-up", "निगरानी के लिए फॉलो-अप"),
        "ROUTINE": ("Routine monthly scale check", "मासिक नियमित वजन जाँच"),
    }
    return reasons[code]


def ward_integrity_review(db: Session, ward_id: str, asof: date) -> dict:
    period = asof.strftime("%Y-%m")
    scope = db.query(Child).filter(
        Child.ward_id == ward_id, Child.is_practice.is_(False), Child.deleted_at.is_(None), Child.dob <= asof,
    )
    ward_children = scope.filter(
        or_(Child.status.is_(None), Child.status != "MIGRATED_OUT", Child.migrated_on > asof),
    ).all()
    scoped_ids = scope.with_entities(Child.child_id).statement
    measurement_scope = (
        Measurement.child_id.in_(scoped_ids), or_(Measurement.ward_id == ward_id, Measurement.ward_id.is_(None)),
        Measurement.is_practice.is_(False), Measurement.deleted_at.is_(None), Measurement.date <= asof,
    )
    measurement_rows = db.query(Measurement).filter(*measurement_scope).all()
    by_child = {
        child_id: latest_integrity_readings(rows, asof)
        for child_id, rows in _group_by_child(measurement_rows).items()
    }
    ward_audits = db.query(MeasurementAudit, Measurement).join(
        Measurement, Measurement.meas_id == MeasurementAudit.meas_id,
    ).filter(*measurement_scope, MeasurementAudit.accepted.is_(True)).all()
    audits = [(audit, row) for audit, row in ward_audits if india_timestamp(audit.entered_at).date() <= asof]
    rapid = rapid_entry_batches(
        (audit.entered_at, audit.entered_by, row.child_id)
        for audit, row in audits
        if india_timestamp(audit.entered_at).strftime("%Y-%m") == period
    )
    alerts = [{**integrity_message("RAPID_ENTRY_ANOMALY"), "evidence": batch} for batch in rapid]
    uniform = _uniform_growth(by_child.get(child.child_id, []) for child in ward_children)
    if uniform is not None:
        alerts.append({**integrity_message("LOW_VARIANCE_FABRICATION"), "evidence": uniform})

    thr = db.query(Thr).filter(
        Thr.child_id.in_(scoped_ids), Thr.period <= period, or_(Thr.ward_id == ward_id, Thr.ward_id.is_(None)),
    ).all()
    handovers = [row for row in thr if row.period == period and row.entitled
                 and (row.collected_on is None or row.collected_on <= asof)]
    reports = db.query(SupplyReport).filter(
        SupplyReport.ward_id == ward_id, SupplyReport.month == period, SupplyReport.kind == "STOCKOUT",
        SupplyReport.status == "OPEN", SupplyReport.deleted_at.is_(None),
    ).all()
    open_stockout = (
        any(india_timestamp(report.reported_at).date() <= asof for report in reports)
        or any(not row.collected and row.miss_reason == "STOCKOUT" for row in handovers)
    )
    has_ledger = db.query(ThrStockLedger.id).filter_by(ward_id=ward_id, cycle_month=period, deleted_at=None).first()
    if has_ledger:
        totals = summarize_stock(db, ward_id, period)
        available = totals["opening_packets"] + totals["received_packets"]
        distributed = totals["distributed_packets"]
        declared_shortage = open_stockout or totals["is_stockout"]
        paper_full = available > 0 and distributed >= available
        mismatch = None
        if totals["stock_variance"] < 0 or distributed > max(0, available) or (open_stockout and paper_full):
            mismatch = dict(allocated_packets=available, distributed_packets=distributed, open_stockout=declared_shortage)
    else:
        mismatch = _thr_mismatch(db.get(ThrStock, (ward_id, period)), handovers, open_stockout)
    if mismatch is not None:
        alerts.append({**integrity_message("THR_MASS_BALANCE_MISMATCH"), "evidence": mismatch})

    risk_tiers = {}
    for row in db.query(Risk).filter(Risk.child_id.in_(scoped_ids), Risk.asof <= asof).order_by(Risk.asof):
        risk_tiers[row.child_id] = row.tier
    dq_by_measurement = defaultdict(set)
    for event in db.query(DqEvent).filter(
        DqEvent.ward_id == ward_id, DqEvent.resolved.is_(False),
        DqEvent.type.in_(("HEAPING", "SHRINKING_HEIGHT")), DqEvent.meas_id.is_not(None),
    ):
        if india_timestamp(event.detected_at).date() <= asof:
            dq_by_measurement[event.meas_id].add(event.type)

    # A worker-level heaping flag applies only to readings ending in the overrepresented digit.
    weights_by_worker = defaultdict(list)
    for audit, row in audits:
        weights_by_worker[audit.entered_by].append(row)
    dq = load_thresholds().dq
    for rows in weights_by_worker.values():
        if detect_heaping_share([row.weight_kg for row in rows], dq.heaping_min_n, dq.heaping_share_max) is None:
            continue
        digits = Counter(round(row.weight_kg * 10) % 10 for row in rows)
        top = max(digits.values())
        for row in rows:
            if digits[round(row.weight_kg * 10) % 10] == top:
                dq_by_measurement[row.meas_id].add("HEAPING")

    thr_by_child = _group_by_child(thr)
    illness_by_child = _group_by_child(db.query(Illness).filter(
        Illness.child_id.in_(scoped_ids), Illness.deleted_at.is_(None), Illness.start <= asof,
    ))
    candidates = []
    priorities = ("GAIN_DESPITE_THR_ILLNESS", "SHRINKING_HEIGHT", "HEAPING", "RED", "YELLOW", "ROUTINE")
    for child in ward_children:
        readings = by_child.get(child.child_id, [])
        if not readings:
            continue
        last = readings[-1]
        prior = readings[-2] if len(readings) >= 2 else None
        reason_codes = set(dq_by_measurement[last.meas_id])
        if prior and prior.meas_type == last.meas_type and last.len_ht_cm < prior.len_ht_cm - 0.5:
            reason_codes.add("SHRINKING_HEIGHT")
        warning = contextual_gain_warning(
            last.date, last.weight_kg, prior, thr_by_child[child.child_id], illness_by_child[child.child_id],
        )
        if warning:
            reason_codes.add(warning["code"])
        tier = risk_tiers.get(child.child_id) or last.tier or {"SAM": "RED", "MAM": "YELLOW"}.get(last.l1_class)
        reason = next(code for code in priorities if code in reason_codes or code in (tier, "ROUTINE"))
        en, hi = _spot_reason(reason)
        candidates.append((priorities.index(reason), child.child_id, dict(
            child_id=child.child_id, name=child.name or child.name_hi or child.child_id, name_hi=child.name_hi,
            age_months=int((asof - child.dob).days / 30.4375), last_weight_kg=last.weight_kg,
            last_measured_date=last.date, selection_reason_en=en, selection_reason_hi=hi,
        )))

    return dict(ward_id=ward_id, asof=asof, alerts=alerts, spot_checks=[row[2] for row in sorted(candidates)[:3]])
