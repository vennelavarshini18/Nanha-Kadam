from typing import Any

from sqlalchemy import Boolean, Float, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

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
