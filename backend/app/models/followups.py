"""Append-only events for worker and supervisor follow-ups."""

from datetime import date
from typing import Optional

from sqlalchemy import Date, ForeignKey, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.crypto import EncryptedText
from app.db.base import Base, SyncMixin


class VisitFollowupEvent(SyncMixin, Base):
    __tablename__ = "visit_followup_events"
    __table_args__ = (UniqueConstraint("followup_id", "stage", name="uq_followup_stage"),)

    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    followup_id: Mapped[str] = mapped_column(String(36), index=True)
    stage: Mapped[str] = mapped_column(String(16))
    child_id: Mapped[str] = mapped_column(ForeignKey("children.child_id"))
    ward_id: Mapped[str] = mapped_column(ForeignKey("ward.ward_id"), index=True)
    actor_id: Mapped[str] = mapped_column(ForeignKey("users.user_id"))
    note: Mapped[str] = mapped_column(EncryptedText("visit_followup_events.note"))
    task: Mapped[Optional[str]] = mapped_column(EncryptedText("visit_followup_events.task"))
    due: Mapped[Optional[date]] = mapped_column(Date)
    owner: Mapped[Optional[str]] = mapped_column(String(16))
