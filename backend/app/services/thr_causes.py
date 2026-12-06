"""F10: THR cause breakdown, >=25% stockout bottleneck detection, and CDPO draft."""

from __future__ import annotations

from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import SupplyReport, Thr, Ward
from app.models.enums import SupplyReportKind
from app.schemas.supervisor import (
    SupervisorThrCausesResponse,
    SupervisorThrWardItem,
    SupplyReportRead,
)
from app.services.thresholds import ThresholdsConfig, load_thresholds


def compute_thr_causes(
    db: Session,
    period: Optional[str] = None,
    ward_id: Optional[str] = None,
    cfg: Optional[ThresholdsConfig] = None,
) -> SupervisorThrCausesResponse:
    """Compute per-ward THR cause breakdown, bottleneck flags, and CDPO escalation draft."""
    thresholds = cfg or load_thresholds()
    bottleneck_thr = thresholds.thr.stockout_bottleneck_rate

    target_period = period
    if target_period is None:
        latest_thr = db.query(Thr.period).order_by(Thr.period.desc()).first()
        target_period = latest_thr[0] if latest_thr else None

    ward_q = db.query(Ward).order_by(Ward.ward_no.asc(), Ward.ward_id.asc())
    if ward_id:
        ward_q = ward_q.filter(Ward.ward_id == ward_id)
    wards = ward_q.all()

    thr_rows = (
        db.query(Thr).filter(Thr.period == target_period, Thr.entitled.is_(True)).all()
        if target_period
        else []
    )
    thr_by_ward: dict[str, list[Thr]] = {}
    for t in thr_rows:
        if t.ward_id:
            thr_by_ward.setdefault(t.ward_id, []).append(t)

    rep_q = db.query(SupplyReport).filter(SupplyReport.deleted_at.is_(None))
    if target_period:
        rep_q = rep_q.filter(SupplyReport.month == target_period)
    if ward_id:
        rep_q = rep_q.filter(SupplyReport.ward_id == ward_id)
    reports = rep_q.order_by(SupplyReport.reported_at.desc()).all()
    short_reports_by_ward: dict[str, int] = {}
    for r in reports:
        if r.kind in (SupplyReportKind.STOCKOUT.value, SupplyReportKind.SHORT_QUANTITY.value):
            short_reports_by_ward[r.ward_id] = short_reports_by_ward.get(r.ward_id, 0) + 1

    ward_items: list[SupervisorThrWardItem] = []
    bottleneck_wards: list[str] = []
    bottleneck_details_hi: list[str] = []

    tot_entitled = 0
    tot_collected = 0
    tot_stockout = 0
    tot_family_absent = 0
    tot_migrated = 0
    tot_other = 0

    for w in wards:
        rows = thr_by_ward.get(w.ward_id, [])
        entitled_n = len(rows)
        collected_n = sum(1 for r in rows if r.collected)
        missed = [r for r in rows if not r.collected]
        stockout_n = sum(1 for r in missed if r.miss_reason == "STOCKOUT")
        family_absent_n = sum(1 for r in missed if r.miss_reason == "FAMILY_ABSENT")
        migrated_n = sum(1 for r in missed if r.miss_reason == "MIGRATED")
        other_n = len(missed) - stockout_n - family_absent_n - migrated_n

        denom = entitled_n - stockout_n
        uptake = round(collected_n / denom, 4) if denom > 0 else 0.0
        stockout_rate = round(stockout_n / entitled_n, 4) if entitled_n > 0 else 0.0
        is_bottleneck = (
            (entitled_n > 0 and stockout_rate >= bottleneck_thr)
            or short_reports_by_ward.get(w.ward_id, 0) >= thresholds.thr.consecutive_short_deliveries
        )
        if is_bottleneck:
            bottleneck_wards.append(w.ward_id)
            pct = round(stockout_rate * 100, 1)
            bottleneck_details_hi.append(
                f"वार्ड {w.ward_no} ({stockout_n}/{entitled_n} स्टॉकआउट, {pct}%)"
            )

        ward_items.append(
            SupervisorThrWardItem(
                ward_id=w.ward_id,
                ward_no=w.ward_no,
                ward_name=w.name,
                entitled_count=entitled_n,
                collected_count=collected_n,
                uptake_rate=uptake,
                stockout_count=stockout_n,
                family_absent_count=family_absent_n,
                migrated_count=migrated_n,
                other_missed_count=other_n,
                stockout_rate=stockout_rate,
                is_bottleneck=is_bottleneck,
            )
        )
        tot_entitled += entitled_n
        tot_collected += collected_n
        tot_stockout += stockout_n
        tot_family_absent += family_absent_n
        tot_migrated += migrated_n
        tot_other += other_n

    if bottleneck_details_hi:
        cdpo_draft_hi = (
            f"विषय: माह {target_period or 'वर्तमान'} में THR राशन आपूर्ति बाधा सूचना।\n"
            f"महोदया/महोदय (CDPO), {', '.join(bottleneck_details_hi)} में स्टॉकआउट दर "
            f"{int(bottleneck_thr * 100)}% से अधिक दर्ज की गई है। कृपया शीघ्र अतिरिक्त राशन आपूर्ति सुनिश्चित करें।"
        )
    else:
        cdpo_draft_hi = (
            f"माह {target_period or 'वर्तमान'} में किसी भी वार्ड में {int(bottleneck_thr * 100)}% से अधिक स्टॉकआउट बाधा नहीं है।"
        )

    return SupervisorThrCausesResponse(
        period=target_period,
        bottleneck_threshold=bottleneck_thr,
        bottleneck_wards=bottleneck_wards,
        total_entitled=tot_entitled,
        total_collected=tot_collected,
        total_stockout=tot_stockout,
        total_family_absent=tot_family_absent,
        total_migrated=tot_migrated,
        total_other_missed=tot_other,
        cdpo_draft_hi=cdpo_draft_hi,
        wards=ward_items,
        supply_reports=[SupplyReportRead.model_validate(r) for r in reports],
    )
