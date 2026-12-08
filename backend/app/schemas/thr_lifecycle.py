from datetime import date
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field

MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"


class StockReceipt(BaseModel):
    id: Optional[UUID] = None
    ward_id: Optional[str] = Field(default=None, max_length=64)
    batch_code: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
    product_type: Literal["BAL_PUSHTIK_KHICHDI", "BAL_PUSHTIK_BARFI"] = "BAL_PUSHTIK_KHICHDI"
    packets_received: int = Field(gt=0, le=100000)
    expiry_date: date
    received_on: Optional[date] = None


class StockoutInput(BaseModel):
    id: Optional[UUID] = None
    ward_id: Optional[str] = Field(default=None, max_length=64)
    declared_on: Optional[date] = None


class ThrPickup(BaseModel):
    child_id: str = Field(min_length=1, max_length=64)
    collected_on: date
    cycle_month: Optional[str] = Field(default=None, pattern=MONTH)
    entered_ration_code: Optional[str] = Field(default=None, max_length=32)
    doorstep_delivery: bool = False


class CallbackOutcome(BaseModel):
    status: Literal["CONFIRMED_RECEIVED", "NOT_RECEIVED_DISCREPANCY", "NO_ANSWER_RETRY"]
    notes: Optional[str] = Field(default=None, max_length=500)
    expected_version: Optional[int] = Field(default=None, ge=1)


class CallbackSyncOutcome(CallbackOutcome):
    ward_id: str = Field(max_length=64)
    cycle_month: str = Field(pattern=MONTH)


class IvrsResult(BaseModel):
    digit: Optional[Literal["1", "2"]] = None
    expected_version: int = Field(ge=1)
