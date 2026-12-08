from __future__ import annotations
from datetime import date, datetime
from typing import Optional, Any

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    JSON,
    String,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.crypto import EncryptedJsonText, EncryptedText
from app.db.base import Base


class VoiceLog(Base):
    __tablename__ = "voice_log"

    utt_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    transcript_hi: Mapped[str] = mapped_column(EncryptedText("voice_log.transcript_hi"), nullable=False)
    asr_conf: Mapped[float] = mapped_column(Float, nullable=False)
    extracted_json: Mapped[dict[str, Any]] = mapped_column(EncryptedJsonText("voice_log.extracted_json.notes_hi", "notes_hi"), nullable=False)
    confirmed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    corrected_fields: Mapped[Optional[list[str]]] = mapped_column(JSON, nullable=True)


class GpsPing(Base):
    __tablename__ = "gps_pings"

    ping_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    visit_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("visits.visit_id"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    accuracy_m: Mapped[float] = mapped_column(Float, nullable=False)


class ReferralEvent(Base):
    __tablename__ = "referral_events"

    event_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ref_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("referrals.ref_id"), nullable=False, index=True
    )
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    actor: Mapped[str] = mapped_column(String(64), nullable=False)


class Share(Base):
    __tablename__ = "shares"

    share_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ref_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("referrals.ref_id"), nullable=False, index=True
    )
    channel: Mapped[str] = mapped_column(String(32), nullable=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    recipient_role: Mapped[str] = mapped_column(String(32), nullable=False)


class CounsellingPlay(Base):
    __tablename__ = "counselling_plays"

    play_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    audio_id: Mapped[str] = mapped_column(String(64), nullable=False)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class ThrMovement(Base):
    __tablename__ = "thr_movement"

    move_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)
    qty: Mapped[int] = mapped_column(Integer, nullable=False)
    type: Mapped[str] = mapped_column(String(32), nullable=False)


class RiskSnapshotWeekly(Base):
    __tablename__ = "risk_snapshot_weekly"

    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), primary_key=True
    )
    week: Mapped[str] = mapped_column(String(16), primary_key=True)
    tier: Mapped[str] = mapped_column(String(16), nullable=False)
    l2_flags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
