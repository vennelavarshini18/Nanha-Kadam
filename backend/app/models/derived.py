from datetime import date, datetime
from typing import Any, Optional

from sqlalchemy import Boolean, Date, DateTime, Float, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.crypto import EncryptedText
from app.db.base import Base


class WardMetricsWeekly(Base):
    __tablename__ = "ward_metrics_weekly"

    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), primary_key=True
    )
    week: Mapped[str] = mapped_column(String(16), primary_key=True)
    drift_rate: Mapped[float] = mapped_column(Float, nullable=False)
    drift_n: Mapped[int] = mapped_column(Integer, nullable=False)
    cluster_flag: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    thr_uptake: Mapped[float] = mapped_column(Float, nullable=False)
    dq_flags: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)


class WorkerImpactMonthly(Base):
    __tablename__ = "worker_impact_monthly"

    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), primary_key=True
    )
    month: Mapped[str] = mapped_column(String(16), primary_key=True)
    yellow_to_green: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    on_time_actions: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class DqEvent(Base):
    __tablename__ = "dq_events"

    dq_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    user_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=True, index=True
    )
    meas_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("measurements.meas_id"), nullable=True, index=True
    )
    type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, default="MED")
    source: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    resolved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    resolution: Mapped[Optional[str]] = mapped_column(EncryptedText("dq_events.resolution"), nullable=True)


class ImpactVerification(Base):
    __tablename__ = "impact_verification"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=True, index=True
    )
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    month: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    verified_by: Mapped[str] = mapped_column(String(64), nullable=False)
    praise_note: Mapped[Optional[str]] = mapped_column(EncryptedText("impact_verification.praise_note"), nullable=True)


class ReadinessStatus(Base):
    __tablename__ = "readiness_status"

    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), primary_key=True
    )
    asof: Mapped[date] = mapped_column(Date, primary_key=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False)
    reasons_json: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
