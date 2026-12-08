"""Ward stock accounting, verified pickups, and household callback transitions."""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.db.base import utc_now
from app.db.thr_ids import family_code, thr_id
from app.models.core import Child, Household, LactatingMother, Measurement, MeasurementAudit, Risk, Thr, User, Ward
from app.models.followups import VisitFollowupEvent
from app.models.thr_lifecycle import ThrCallback, ThrStockLedger
from app.schemas.thr_lifecycle import CallbackOutcome, StockoutInput, StockReceipt, ThrPickup
from app.services.auth import enforce_ward_scope
from app.services.data_integrity import india_timestamp, rapid_entry_batches

FAMILY = "FAMILY_CODE_VERIFIED"
DOORSTEP = "DOORSTEP_DELIVERY_VERIFIED"
UNVERIFIED = "UNVERIFIED_AWW_ONLY"
PENDING = "PENDING_CALL"
DISCREPANCY = "NOT_RECEIVED_DISCREPANCY"
RETRY = "NO_ANSWER_RETRY"
CONFIRMED = "CONFIRMED_RECEIVED"
IVRS_PROMPT = "नमस्ते, आंगनवाड़ी से इस महीने का पोषण राशन मिला हो तो 1 दबाएँ, नहीं मिला हो तो 2 दबाएँ।"
PRIORITIES = ("UNVERIFIED_PICKUP", "SILENT_DROPOFF", "HIGH_RISK_SAM_MAM", "RAPID_ENTRY_FLAG", "RANDOM_20_PCT")


def today_ist() -> date:
    return india_timestamp(utc_now()).date()


def scoped_ward(db: Session, user: User, ward_id: Optional[str], *, write: bool = False) -> str:
    ward_id = enforce_ward_scope(user, ward_id)
    if not ward_id:
        raise HTTPException(422, "Select a ward")
    if write and db.get_bind().dialect.name == "sqlite":
        # Acquire SQLite's write lock before reading balances. PostgreSQL locks one ward row.
        db.execute(update(Ward).where(Ward.ward_id == ward_id).values(ward_no=Ward.ward_no))
    query = select(Ward.ward_id).where(Ward.ward_id == ward_id)
    if write:
        query = query.with_for_update()
    if not db.scalar(query):
        raise HTTPException(404, "Ward not found")
    return ward_id


def ledger_rows(db: Session, ward_id: str, month: str) -> list[ThrStockLedger]:
    return db.query(ThrStockLedger).filter(
        ThrStockLedger.ward_id == ward_id, ThrStockLedger.cycle_month <= month,
        ThrStockLedger.deleted_at.is_(None),
    ).order_by(ThrStockLedger.updated_at, ThrStockLedger.id).all()


def active_batches(rows: list[ThrStockLedger], day: date) -> list[dict]:
    batches = {}
    for row in rows:
        if row.batch_code == "UNALLOCATED":
            continue
        key = (row.batch_code, row.product_type)
        batch = batches.setdefault(key, dict(batch_code=row.batch_code, product_type=row.product_type,
                                            expiry_date=row.expiry_date, remaining_packets=0))
        batch["remaining_packets"] += row.packets_delta
    return sorted(
        (batch for batch in batches.values() if batch["remaining_packets"] > 0
         and (batch["expiry_date"] is None or batch["expiry_date"] >= day)),
        key=lambda batch: (batch["expiry_date"] or date.max, batch["batch_code"], batch["product_type"]),
    )


def summarize_stock(db: Session, ward_id: str, month: str) -> dict:
    rows = ledger_rows(db, ward_id, month)
    cycle = [row for row in rows if row.cycle_month == month]
    opening = sum(row.packets_delta for row in rows if row.cycle_month < month)
    receipts = [row for row in cycle if row.entry_type == "DISPATCH_RECEIVED"]
    received = sum(row.packets_delta for row in receipts)
    distributed = [row for row in cycle if row.entry_type == "DISTRIBUTED"]
    modes = dict(db.query(Thr.stock_ledger_id, Thr.verification_mode).filter(
        Thr.ward_id == ward_id, Thr.period == month, Thr.collected.is_(True), Thr.stock_ledger_id.is_not(None),
    ).all())
    available = opening + sum(row.packets_delta for row in cycle)
    day = today_ist() if month == today_ist().strftime("%Y-%m") else date.fromisoformat(month + "-01")
    batches = active_batches(rows, day)
    usable = max(0, min(available, sum(batch["remaining_packets"] for batch in batches)))
    stock_marker = next((row for row in reversed(rows)
                         if row.entry_type in ("STOCKOUT_DECLARED", "DISPATCH_RECEIVED")), None)
    is_stockout = usable == 0 or bool(stock_marker and stock_marker.entry_type == "STOCKOUT_DECLARED")
    unverified = sum(-row.packets_delta for row in distributed if modes.get(row.id, UNVERIFIED) == UNVERIFIED)
    total = sum(-row.packets_delta for row in distributed)
    return dict(
        ward_id=ward_id, cycle_month=month, opening_packets=opening, received_packets=received,
        received_batches=len({row.batch_code for row in receipts}),
        distributed_packets=total,
        verified_family_packets=sum(-row.packets_delta for row in distributed if modes.get(row.id) == FAMILY),
        verified_doorstep_packets=sum(-row.packets_delta for row in distributed if modes.get(row.id) == DOORSTEP),
        unverified_packets=unverified, remaining_balance=available, available_packets=usable,
        active_batches=batches, is_stockout=is_stockout,
        stock_variance=sum(row.packets_delta for row in distributed if row.batch_code == "UNALLOCATED"),
        distributed_exceeds_received=total > received, unverified_high=total > 0 and unverified * 4 > total,
    )


def stock_receipt(db: Session, user: User, item: StockReceipt, key: Optional[str] = None) -> ThrStockLedger:
    ward = scoped_ward(db, user, item.ward_id, write=True)
    day = item.received_on or today_ist()
    if day > today_ist() or item.expiry_date < day or item.batch_code.upper() == "UNALLOCATED":
        raise HTTPException(422, "Invalid receipt date, expiry or batch code")
    key = key or (str(item.id) if item.id else str(uuid4()))
    batch_code = item.batch_code.upper()
    existing = db.get(ThrStockLedger, key)
    if existing:
        if (existing.ward_id, existing.batch_code, existing.product_type, existing.packets_delta, existing.expiry_date) != (
            ward, batch_code, item.product_type, item.packets_received, item.expiry_date,
        ) or existing.entry_type != "DISPATCH_RECEIVED":
            raise HTTPException(409, "Different receipt already uses this ID")
        return existing
    month = day.strftime("%Y-%m")
    rows = ledger_rows(db, ward, month)
    if any(row.batch_code == batch_code and row.entry_type == "DISPATCH_RECEIVED"
           and (row.expiry_date != item.expiry_date or row.product_type != item.product_type) for row in rows):
        raise HTTPException(409, "This batch already has a different product or expiry date")
    return _append(db, user, ward, key, month, day, rows, batch_code, item.product_type,
                   "DISPATCH_RECEIVED", item.packets_received, item.expiry_date)


def _append(db, user, ward, key, month, day, rows, batch_code, product, entry_type, delta, expiry, child_id=None):
    now = utc_now()
    stamp = now if day == today_ist() else datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc)
    row = ThrStockLedger(
        id=key, client_uuid=key, ward_id=ward, cycle_month=month, batch_code=batch_code,
        product_type=product, entry_type=entry_type, packets_delta=delta,
        balance_after=sum(prior.packets_delta for prior in rows) + delta, expiry_date=expiry,
        child_id=child_id, recorded_by=user.user_id, recorded_at=stamp, updated_at=now, version=1,
    )
    db.add(row)
    db.flush()
    return row


def declare_stockout(db: Session, user: User, item: StockoutInput, key: Optional[str] = None) -> ThrStockLedger:
    ward = scoped_ward(db, user, item.ward_id, write=True)
    day = item.declared_on or today_ist()
    if day > today_ist():
        raise HTTPException(422, "Stockout date is in the future")
    key = key or (str(item.id) if item.id else str(uuid4()))
    existing = db.get(ThrStockLedger, key)
    if existing:
        if existing.ward_id != ward or existing.entry_type != "STOCKOUT_DECLARED":
            raise HTTPException(409, "Different entry already uses this ID")
        return existing
    month = day.strftime("%Y-%m")
    return _append(db, user, ward, key, month, day, ledger_rows(db, ward, month),
                   "UNALLOCATED", "UNSPECIFIED", "STOCKOUT_DECLARED", 0, None)


def _doorstep_eligible(db: Session, child: Child, day: date) -> bool:
    risk = db.query(Risk).filter(Risk.child_id == child.child_id, Risk.asof <= day).order_by(Risk.asof.desc()).first()
    if risk is not None and risk.tier == "RED":
        return True
    if risk is None:
        last = db.query(Measurement).filter(
            Measurement.child_id == child.child_id, Measurement.date <= day,
            Measurement.deleted_at.is_(None), Measurement.is_practice.is_(False),
        ).order_by(Measurement.date.desc(), Measurement.measured_at.desc()).first()
        if last and (last.tier == "RED" or last.l1_class == "SAM"):
            return True
    return bool(db.scalar(select(LactatingMother.id).where(
        LactatingMother.linked_child_id == child.child_id, LactatingMother.deleted_at.is_(None),
    ).limit(1)))


def record_pickup(db: Session, user: User, item: ThrPickup, *, allow_previous_cycle: bool = False) -> Thr:
    child = db.get(Child, item.child_id)
    day = item.collected_on
    if child is None or child.deleted_at or child.is_practice:
        raise HTTPException(404, "Child not found")
    ward = scoped_ward(db, user, child.ward_id, write=True)
    if day > today_ist() or day < child.dob or child.status == "MIGRATED_OUT":
        raise HTTPException(422, "Pickup date or enrollment is invalid")
    month = item.cycle_month or day.strftime("%Y-%m")
    if month != day.strftime("%Y-%m") and (not allow_previous_cycle or month > day.strftime("%Y-%m")):
        raise HTTPException(422, "Pickup date must match the cycle")
    ration = db.get(Thr, (child.child_id, month), populate_existing=True)
    if ration is not None and ration.collected:
        return ration
    if ration is None:
        ration = Thr(child_id=child.child_id, ward_id=ward, period=month, entitled=True)
        db.add(ration)
    elif not ration.entitled:
        raise HTTPException(422, "Child is not enrolled for THR in this cycle")
    household = db.get(Household, child.household_id)
    if household is None or household.ward_id != ward or household.deleted_at:
        raise HTTPException(422, "Household is unavailable")
    entered = (item.entered_ration_code or "").strip()
    matches = entered == (household.family_ration_code or family_code(household.household_id))
    mode = FAMILY if matches else DOORSTEP if item.doorstep_delivery and _doorstep_eligible(db, child, day) else UNVERIFIED
    stock_month = day.strftime("%Y-%m")
    rows = ledger_rows(db, ward, stock_month)
    batches = active_batches([row for row in rows if india_timestamp(row.recorded_at).date() <= day], day)
    batch = batches[0] if batches and sum(row.packets_delta for row in rows) > 0 else {}
    entry = _append(
        db, user, ward, thr_id("distribution", child.child_id, month), stock_month, day, rows,
        batch.get("batch_code", "UNALLOCATED"), batch.get("product_type", "UNSPECIFIED"),
        "DISTRIBUTED", -1, batch.get("expiry_date"), child.child_id,
    )
    ration.thr_id = ration.thr_id or thr_id("pickup", child.child_id, month)
    ration.ward_id, ration.collected, ration.collected_on = ward, True, day
    ration.packets_given, ration.miss_reason, ration.pickup_recorded_at = 1, None, utc_now()
    ration.verification_mode, ration.stock_ledger_id = mode, entry.id
    # Keep matched evidence only. An incorrect code is never echoed or retained.
    ration.entered_ration_code = entered if matches else None
    ration.needs_review = not batch
    db.flush()
    return ration


def _rapid_children(db: Session, ward_id: str, month: str) -> set[str]:
    rows = db.query(MeasurementAudit, Measurement).join(Measurement, Measurement.meas_id == MeasurementAudit.meas_id).join(
        Child, Child.child_id == Measurement.child_id,
    ).filter(
        Child.ward_id == ward_id, Child.is_practice.is_(False), Child.deleted_at.is_(None),
        Measurement.date >= date.fromisoformat(month + "-01"), Measurement.is_practice.is_(False),
        Measurement.deleted_at.is_(None), MeasurementAudit.accepted.is_(True),
    ).all()
    entries = [(india_timestamp(audit.entered_at), audit.entered_by, row.child_id) for audit, row in rows
               if india_timestamp(audit.entered_at).strftime("%Y-%m") == month]
    batches = rapid_entry_batches(entries)
    return {child_id for stamp, worker, child_id in entries for batch in batches
            if worker == batch["worker_id"] and batch["start"] <= stamp <= batch["end"]}


def sample_callbacks(db: Session, ward_id: str, month: str) -> list[ThrCallback]:
    cycle_end = _month_end(month)
    children = db.query(Child).filter(
        Child.ward_id == ward_id, Child.deleted_at.is_(None), Child.is_practice.is_(False),
        Child.is_scripted.is_(False), Child.status.is_distinct_from("MIGRATED_OUT"),
        Child.dob <= today_ist(), Child.dob < cycle_end,
    ).all()
    ids = [child.child_id for child in children]
    rations = {row.child_id: row for row in db.query(Thr).filter(Thr.child_id.in_(ids), Thr.period == month)}
    risks = {}
    for row in db.query(Risk).filter(
        Risk.child_id.in_(ids), Risk.asof <= today_ist(), Risk.asof < cycle_end,
    ).order_by(Risk.asof):
        risks[row.child_id] = row
    rapid = _rapid_children(db, ward_id, month)
    candidates = {}
    for child in children:
        row, risk = rations.get(child.child_id), risks.get(child.child_id)
        reason = (
            PRIORITIES[0] if row and row.collected and row.verification_mode == UNVERIFIED else
            PRIORITIES[1] if risk and "SILENT_DROPOFF" in (risk.l2_flags or []) else
            PRIORITIES[2] if risk and risk.tier in ("RED", "YELLOW") else
            PRIORITIES[3] if child.child_id in rapid else PRIORITIES[4]
        )
        key = child.household_id
        candidate = (PRIORITIES.index(reason), child.child_id, reason, child, row)
        if key not in candidates or candidate[:2] < candidates[key][:2]:
            candidates[key] = candidate
    old = {row.household_id: row for row in db.query(ThrCallback).filter_by(ward_id=ward_id, cycle_month=month)}
    target = min(len(candidates), max(3, (len(candidates) + 4) // 5))
    selected = []
    now = utc_now()
    for key in sorted(candidates, key=lambda key: (
        0 if key in old and old[key].status != PENDING else 1,
        candidates[key][0], thr_id("sample", ward_id, month, key),
    ))[:target]:
        _, _, reason, child, ration = candidates[key]
        entry = old.get(key)
        if entry is None:
            identifier = thr_id("callback", ward_id, month, key)
            entry = ThrCallback(
                id=identifier, client_uuid=identifier, ward_id=ward_id, child_id=child.child_id,
                household_id=key, cycle_month=month, selection_reason=reason, status=PENDING,
                callback_channel="SUPERVISOR_CALL", updated_at=now, version=1,
                thr_event_id=ration.thr_id if ration else None,
            )
            db.add(entry)
        elif entry.status == PENDING:
            event_id = ration.thr_id if ration else None
            if entry.deleted_at or (entry.child_id, entry.thr_event_id, entry.selection_reason) != (child.child_id, event_id, reason):
                entry.child_id, entry.thr_event_id, entry.selection_reason = child.child_id, event_id, reason
                entry.deleted_at, entry.updated_at, entry.version = None, now, entry.version + 1
        selected.append(entry)
    selected_keys = {entry.household_id for entry in selected}
    for key, entry in old.items():
        if key not in selected_keys and not entry.deleted_at:
            entry.deleted_at, entry.updated_at, entry.version = now, now, entry.version + 1
    db.flush()
    return selected


def _month_end(month: str) -> date:
    start = date.fromisoformat(month + "-01")
    return (start.replace(day=28) + timedelta(days=4)).replace(day=1)


def callback_details(db: Session, rows: list[ThrCallback]) -> list[dict]:
    children = {child.child_id: child for child in db.query(Child).filter(
        Child.child_id.in_([row.child_id for row in rows]),
    )}
    output = []
    for row in rows:
        child = children.get(row.child_id)
        if child is None or child.deleted_at:
            continue
        ration = db.get(Thr, (child.child_id, row.cycle_month))
        entry = {column.name: getattr(row, column.name) for column in row.__table__.columns}
        output.append(dict(
            **entry, name=child.name, name_hi=child.name_hi, caregiver_phone=child.caregiver_phone,
            verification_mode=ration.verification_mode if ration and ration.collected else None,
            needs_review=bool(ration and ration.needs_review),
        ))
    return output


def resolve_callback(db: Session, user: User, key: str, outcome: CallbackOutcome, *,
                     ward_id: Optional[str] = None, month: Optional[str] = None,
                     channel: str = "SUPERVISOR_CALL") -> ThrCallback:
    if user.role not in ("MUKHYA_SEVIKA", "ADMIN"):
        raise HTTPException(403, "Only supervisors can resolve callbacks")
    if month and month > today_ist().strftime("%Y-%m"):
        raise HTTPException(422, "Callback cycle is in the future")
    row = db.get(ThrCallback, key)
    ward = scoped_ward(db, user, row.ward_id if row else ward_id, write=True)
    if ward_id and ward_id != ward:
        raise HTTPException(403, "Callback belongs to another ward")
    if row is None and month:
        sample_callbacks(db, ward, month)
    row = db.get(ThrCallback, key, populate_existing=True)
    if row is None or row.deleted_at:
        raise HTTPException(404, "Callback not found")
    same_outcome = row.status == outcome.status and row.callback_channel == channel
    if outcome.expected_version is not None and row.version != outcome.expected_version:
        if same_outcome and row.version == outcome.expected_version + 1:
            return row
        raise HTTPException(409, "Callback changed. Refresh before resolving it")
    if row.status in (CONFIRMED, DISCREPANCY):
        if same_outcome:
            return row
        raise HTTPException(409, "Callback already closed")
    now = utc_now()
    row.status, row.callback_channel, row.notes = outcome.status, channel, outcome.notes
    row.resolved_by, row.resolved_at = user.user_id, now
    row.updated_at, row.version = now, row.version + 1
    if row.status == DISCREPANCY:
        ration = db.get(Thr, (row.child_id, row.cycle_month))
        if ration and ration.collected:
            ration.needs_review, ration.pickup_recorded_at = True, now
            row.thr_event_id = ration.thr_id
        ticket = thr_id("investigation", row.id)
        if db.get(VisitFollowupEvent, ticket) is None:
            db.add(VisitFollowupEvent(
                event_id=ticket, followup_id=ticket, client_uuid=ticket, stage="REPORTED",
                child_id=row.child_id, ward_id=ward, actor_id=user.user_id,
                note="Family reported missing ration / परिवार ने बताया कि राशन नहीं मिला।",
                task="Check the family and batch records / परिवार और बैच के रिकॉर्ड जाँचें।",
                due=today_ist() + timedelta(days=2), updated_at=now,
            ))
    db.flush()
    return row
