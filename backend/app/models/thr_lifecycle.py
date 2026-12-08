from datetime import date, datetime
from typing import Optional

from sqlalchemy import DateTime, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, SyncMixin


class ThrStockLedger(SyncMixin, Base):
    __tablename__ = "thr_stock_ledger"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    ward_id: Mapped[str] = mapped_column(ForeignKey("ward.ward_id"), index=True)
    cycle_month: Mapped[str] = mapped_column(String(7), index=True)
    batch_code: Mapped[str] = mapped_column(String(64))
    product_type: Mapped[str] = mapped_column(String(32))
    entry_type: Mapped[str] = mapped_column(String(24))
    packets_delta: Mapped[int]
    balance_after: Mapped[int]
    expiry_date: Mapped[Optional[date]]
    child_id: Mapped[Optional[str]] = mapped_column(ForeignKey("children.child_id"))
    recorded_by: Mapped[str] = mapped_column(ForeignKey("users.user_id"))
    recorded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ThrCallback(SyncMixin, Base):
    __tablename__ = "thr_callbacks"
    __table_args__ = (UniqueConstraint("ward_id", "household_id", "cycle_month", name="uq_thr_callback_cycle"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    ward_id: Mapped[str] = mapped_column(ForeignKey("ward.ward_id"), index=True)
    child_id: Mapped[str] = mapped_column(ForeignKey("children.child_id"))
    household_id: Mapped[str] = mapped_column(ForeignKey("households.household_id"))
    thr_event_id: Mapped[Optional[str]] = mapped_column(String(64))
    cycle_month: Mapped[str] = mapped_column(String(7), index=True)
    selection_reason: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(32))
    callback_channel: Mapped[str] = mapped_column(String(24))
    notes: Mapped[Optional[str]] = mapped_column(Text)
    resolved_by: Mapped[Optional[str]] = mapped_column(ForeignKey("users.user_id"))
    resolved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
