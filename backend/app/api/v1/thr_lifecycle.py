"""Authenticated stock, pickup, reconciliation and IVRS gateway endpoints."""

from datetime import date
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.models.core import User, Ward
from app.schemas.thr_lifecycle import CallbackOutcome, IvrsResult, MONTH, StockoutInput, StockReceipt, ThrPickup
from app.schemas.timeline import ThrRead
from app.services.auth import get_current_user, get_db
from app.services.registration import model_row, receipt_lock
from app.services.risk_engine import evaluate_child_risk
from app.services.thr_lifecycle import (
    CONFIRMED, DISCREPANCY, IVRS_PROMPT, PENDING, RETRY, callback_details, declare_stockout,
    record_pickup, resolve_callback, sample_callbacks, scoped_ward, stock_receipt, summarize_stock, today_ist,
)

router = APIRouter(tags=["thr"])


def _supervisor(user: User) -> None:
    if user.role not in ("MUKHYA_SEVIKA", "ADMIN"):
        raise HTTPException(403, "Supervisor role required")


def _cycle(month: Optional[str]) -> str:
    period = month or today_ist().strftime("%Y-%m")
    try:
        first = date.fromisoformat(period + "-01")
    except ValueError:
        raise HTTPException(422, "Invalid cycle month")
    if first > today_ist():
        raise HTTPException(422, "Cycle month is in the future")
    return period


@router.get("/thr/stock/{ward_id}")
def get_stock(ward_id: str, cycle_month: Optional[str] = Query(default=None, pattern=MONTH),
              user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return summarize_stock(db, scoped_ward(db, user, ward_id), _cycle(cycle_month))


@router.post("/thr/stock/receive", status_code=201)
def receive_stock(item: StockReceipt, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    receipt_lock(db)
    result = model_row(stock_receipt(db, user, item))
    db.commit()
    return result


@router.post("/thr/stock/stockout", status_code=201)
def post_stockout(item: StockoutInput, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    receipt_lock(db)
    result = model_row(declare_stockout(db, user, item))
    db.commit()
    return result


@router.post("/thr/pickups", response_model=ThrRead, status_code=201)
def pickup(item: ThrPickup, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    receipt_lock(db)
    row = record_pickup(db, user, item)
    if row.stock_ledger_id:
        evaluate_child_risk(db, row.child_id, item.collected_on, persist=True)
    result = ThrRead.model_validate(row)
    db.commit()
    return result


def _review(db: Session, user: User, ward_id: Optional[str], month: str, *, with_stock: bool = True) -> dict:
    _supervisor(user)
    receipt_lock(db)
    ward_ids = [ward_id] if ward_id else [row.ward_id for row in db.query(Ward.ward_id).order_by(Ward.ward_id)]
    ledgers, callbacks = [], []
    for key in ward_ids:
        scoped_ward(db, user, key, write=True)
        callbacks.extend(callback_details(db, sample_callbacks(db, key, month)))
        if with_stock:
            ledgers.append(summarize_stock(db, key, month))
    db.commit()
    return {"cycle_month": month, "wards": ledgers, "callbacks": callbacks}


@router.get("/supervisor/thr-reconciliation")
def reconciliation(ward_id: Optional[str] = None, cycle_month: Optional[str] = Query(default=None, pattern=MONTH),
                   user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _review(db, user, ward_id, _cycle(cycle_month))


@router.post("/supervisor/thr-callbacks/{callback_id}/resolve")
def callback_outcome(callback_id: UUID, outcome: CallbackOutcome,
                     user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    receipt_lock(db)
    result = model_row(resolve_callback(db, user, str(callback_id), outcome))
    db.commit()
    return result


@router.get("/supervisor/thr-ivrs/jobs")
def ivrs_jobs(ward_id: Optional[str] = None, cycle_month: Optional[str] = Query(default=None, pattern=MONTH),
              user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """A connected dialer polls with a supervisor JWT and deduplicates by job ID."""
    review = _review(db, user, ward_id, _cycle(cycle_month), with_stock=False)
    return {"language": "hi-IN", "prompt": IVRS_PROMPT, "jobs": [
        {"job_id": f"{row['id']}:{row['version']}", "callback_id": row["id"],
         "version": row["version"], "phone": row["caregiver_phone"]}
        for row in review["callbacks"] if row["status"] in (PENDING, RETRY) and row["caregiver_phone"]
    ]}


@router.post("/supervisor/thr-ivrs/{callback_id}/result")
def ivrs_result(callback_id: UUID, result: IvrsResult,
                user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    receipt_lock(db)
    outcome = CallbackOutcome(status={"1": CONFIRMED, "2": DISCREPANCY}.get(result.digit, RETRY),
                              expected_version=result.expected_version)
    row = resolve_callback(db, user, str(callback_id), outcome, channel="HINDI_IVRS")
    response = model_row(row)
    db.commit()
    return response
