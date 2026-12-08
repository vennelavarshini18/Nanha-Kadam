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
    false,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.utils.crypto import EncryptedJsonText, EncryptedText
from app.db.base import Base, SyncMixin, utc_now


class Village(Base):
    __tablename__ = "village"

    village_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    name_hi: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    block: Mapped[str] = mapped_column(String(120), nullable=False)
    district: Mapped[str] = mapped_column(String(120), nullable=False)
    state: Mapped[str] = mapped_column(String(120), nullable=False)
    lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lng: Mapped[Optional[float]] = mapped_column(Float, nullable=True)


class Ward(Base):
    __tablename__ = "ward"

    ward_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    village_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("village.village_id"), nullable=False, index=True
    )
    ward_no: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    name_hi: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    is_hero: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    awc_code: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    aww_user_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class User(Base):
    __tablename__ = "users"

    user_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(EncryptedText("users.name"), nullable=False)
    name_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("users.name_hi"), nullable=True)
    joined_on: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    training_status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="NOT_STARTED"
    )
    badge_on: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    abhyas_completed: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    phone_masked: Mapped[Optional[str]] = mapped_column(EncryptedText("users.phone_masked"), nullable=True)


class Facility(Base):
    __tablename__ = "facility"

    facility_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    name_hi: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    village_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("village.village_id"), nullable=True, index=True
    )
    capacity_beds: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lng: Mapped[Optional[float]] = mapped_column(Float, nullable=True)


class Household(SyncMixin, Base):
    __tablename__ = "households"

    household_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lng: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    geo_accuracy_m: Mapped[Optional[float]] = mapped_column(Float)
    geo_updated_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    geo_updated_by: Mapped[Optional[str]] = mapped_column(String(64))
    geo_update_reason: Mapped[Optional[str]] = mapped_column(String(32))
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), index=True)
    wealth_q: Mapped[int] = mapped_column(Integer, nullable=False)
    mother_edu: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    water_src: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    sanitation: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    migrant_flag: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    head_name: Mapped[Optional[str]] = mapped_column(EncryptedText("households.head_name"), nullable=True)
    head_name_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("households.head_name_hi"), nullable=True)
    bpl_card: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    created_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class HouseholdLocationUpdate(SyncMixin, Base):
    __tablename__ = "household_location_updates"

    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    household_id: Mapped[str] = mapped_column(ForeignKey("households.household_id"), index=True)
    ward_id: Mapped[str] = mapped_column(ForeignKey("ward.ward_id"), index=True)
    actor_id: Mapped[str] = mapped_column(ForeignKey("users.user_id"))
    reason: Mapped[str] = mapped_column(String(32))
    old_lat: Mapped[Optional[float]] = mapped_column(Float)
    old_lon: Mapped[Optional[float]] = mapped_column(Float)
    new_lat: Mapped[float] = mapped_column(Float)
    new_lon: Mapped[float] = mapped_column(Float)
    accuracy_m: Mapped[float] = mapped_column(Float)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Child(SyncMixin, Base):
    __tablename__ = "children"

    child_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    household_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("households.household_id"), nullable=False, index=True
    )
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    name: Mapped[Optional[str]] = mapped_column(EncryptedText("children.name"), nullable=True)
    name_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("children.name_hi"), nullable=True)
    dob: Mapped[date] = mapped_column(Date, nullable=False)
    sex: Mapped[str] = mapped_column(String(8), nullable=False)
    birth_wt_kg: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lbw: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    ebf_months: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    comp_feed_start_m: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    migrant_flag: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    is_scripted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_practice: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    session_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    entry_mode: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    muac_band: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    synth_batch: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    enrolled_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    status: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    mother_name: Mapped[Optional[str]] = mapped_column(EncryptedText("children.mother_name"))
    father_or_guardian_name: Mapped[Optional[str]] = mapped_column(EncryptedText("children.father_or_guardian_name"))
    caregiver_phone: Mapped[Optional[str]] = mapped_column(EncryptedText("children.caregiver_phone"))
    mcp_card_verified: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    migrated_on: Mapped[Optional[date]] = mapped_column(Date)
    migration_reason: Mapped[Optional[str]] = mapped_column(EncryptedText("children.migration_reason"))
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), index=True)


class CentreDay(Base):
    __tablename__ = "centre_day"

    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), primary_key=True
    )
    date: Mapped[date] = mapped_column(Date, primary_key=True)
    centre_day_id: Mapped[Optional[str]] = mapped_column(
        String(64), unique=True, nullable=True
    )
    open: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    hcm_planned: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    hcm_served: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    closed_reason: Mapped[Optional[str]] = mapped_column(EncryptedText("centre_day.closed_reason"), nullable=True)


class Measurement(SyncMixin, Base):
    __tablename__ = "measurements"

    meas_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    month_idx: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    measured_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    received_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now, index=True,
    )
    age_days: Mapped[int] = mapped_column(Integer, nullable=False)
    age_months: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    weight_kg: Mapped[float] = mapped_column(Float, nullable=False)
    len_ht_cm: Mapped[float] = mapped_column(Float, nullable=False)
    meas_type: Mapped[str] = mapped_column(String(16), nullable=False)
    muac_cm: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    oedema: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    z_wfh: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    z_wfa: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    z_hfa: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    z_muac: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    l1_class: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    tier: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    is_scripted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_practice: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    session_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    entry_mode: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    muac_band: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)


class MeasurementAudit(Base):
    __tablename__ = "measurement_audit"

    meas_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("measurements.meas_id"), primary_key=True
    )
    entered_by: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=False, index=True
    )
    entered_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    entry_method: Mapped[str] = mapped_column(String(16), nullable=False)
    device_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    edited_from: Mapped[Optional[str]] = mapped_column(EncryptedText("measurement_audit.edited_from"), nullable=True)
    guardian_msg: Mapped[Optional[str]] = mapped_column(EncryptedText("measurement_audit.guardian_msg"), nullable=True)
    accepted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class Attendance(SyncMixin, Base):
    __tablename__ = "attendance"

    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), primary_key=True
    )
    date: Mapped[date] = mapped_column(Date, primary_key=True)
    attendance_id: Mapped[Optional[str]] = mapped_column(
        String(64), unique=True, nullable=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    centre_day_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    present: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    hcm_taken: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    lethargic: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class Thr(Base):
    __tablename__ = "thr"

    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), primary_key=True
    )
    period: Mapped[str] = mapped_column(String(16), primary_key=True)
    thr_id: Mapped[Optional[str]] = mapped_column(String(64), unique=True, nullable=True)
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    month_idx: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    entitled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    collected: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    collected_on: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    pickup_recorded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    packets_given: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    miss_reason: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)


class ThrStock(Base):
    __tablename__ = "thr_stock"

    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), primary_key=True
    )
    month: Mapped[str] = mapped_column(String(16), primary_key=True)
    stock_id: Mapped[Optional[str]] = mapped_column(String(64), unique=True, nullable=True)
    month_idx: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    opening_packets: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    received: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    issued: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    closing_packets: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    stockout_days: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    stockout_flag: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)


class Illness(SyncMixin, Base):
    __tablename__ = "illness"
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), index=True)

    ill_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    month_idx: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    start: Mapped[date] = mapped_column(Date, nullable=False)
    end: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    duration_days: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    severity: Mapped[str] = mapped_column(String(32), nullable=False)
    source: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    treated: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)


class Immunisation(SyncMixin, Base):
    __tablename__ = "immunisation"
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), index=True)

    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), primary_key=True
    )
    vaccine: Mapped[str] = mapped_column(String(32), primary_key=True)
    imm_id: Mapped[Optional[str]] = mapped_column(String(64), unique=True, nullable=True)
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    dose_name: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    due_age_months: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    due: Mapped[date] = mapped_column(Date, nullable=False)
    given: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    source: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    recorded_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class Visit(SyncMixin, Base):
    __tablename__ = "visits"
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), index=True)

    visit_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    user_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=True, index=True
    )
    planned: Mapped[date] = mapped_column(Date, nullable=False)
    actual: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    lat: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lng: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    dist_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    dist_bucket: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    accuracy_m: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    gps_status: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    gps_coaching: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    outcome: Mapped[Optional[str]] = mapped_column(EncryptedText("visits.outcome"), nullable=True)


class AshaNote(SyncMixin, Base):
    __tablename__ = "asha_notes"

    note_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)
    author: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=False, index=True
    )
    note_type: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    text_hi: Mapped[str] = mapped_column(EncryptedText("asha_notes.text_hi"), nullable=False)
    tags: Mapped[Optional[list[str]]] = mapped_column(EncryptedJsonText("asha_notes.tags"), nullable=True)


class Alert(Base):
    __tablename__ = "alerts"

    alert_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    created: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    tier: Mapped[str] = mapped_column(String(16), nullable=False)
    acknowledged_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    escalated_to: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=True
    )


class Action(SyncMixin, Base):
    __tablename__ = "actions"

    action_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    created: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    trigger: Mapped[str] = mapped_column(String(64), nullable=False)
    tier: Mapped[str] = mapped_column(String(16), nullable=False)
    action_code: Mapped[str] = mapped_column(String(64), nullable=False)
    forecast_weeks_low: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    forecast_weeks_high: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    due: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="OPEN")
    resolved_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    override_not_applicable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    override_reason: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    override_note: Mapped[Optional[str]] = mapped_column(EncryptedText("actions.override_note"), nullable=True)
    override_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    override_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    received_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True, index=True)


class Referral(SyncMixin, Base):
    __tablename__ = "referrals"

    ref_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    facility_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("facility.facility_id"), nullable=True, index=True
    )
    created: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    criteria: Mapped[str] = mapped_column(EncryptedText("referrals.criteria"), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="GENERATED")
    admitted_on: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    discharged_on: Mapped[Optional[date]] = mapped_column(Date, nullable=True)


class Risk(Base):
    __tablename__ = "risk"

    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), primary_key=True
    )
    asof: Mapped[date] = mapped_column(Date, primary_key=True)
    l1_class: Mapped[str] = mapped_column(String(16), nullable=False)
    l2_flags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    p30: Mapped[float] = mapped_column(Float, nullable=False)
    p60: Mapped[float] = mapped_column(Float, nullable=False)
    tier: Mapped[str] = mapped_column(String(16), nullable=False)
    action_code: Mapped[str] = mapped_column(String(64), nullable=False)
    forecast_weeks_low: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    forecast_weeks_high: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    tier_transition: Mapped[Optional[str]] = mapped_column(String(24), nullable=True)
    recovery_gate_reason: Mapped[Optional[dict[str, str]]] = mapped_column(JSON, nullable=True)
    trigger: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)


class RiskReason(Base):
    __tablename__ = "risk_reasons"

    reason_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    child_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("children.child_id"), nullable=False, index=True
    )
    asof: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    feature: Mapped[str] = mapped_column(String(64), nullable=False)
    contribution: Mapped[float] = mapped_column(Float, nullable=False)
    reason_code: Mapped[str] = mapped_column(String(64), nullable=False)


class TrainingProgress(Base):
    __tablename__ = "training_progress"

    user_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), primary_key=True
    )
    module: Mapped[str] = mapped_column(String(64), primary_key=True)
    attempt: Mapped[int] = mapped_column(Integer, primary_key=True)
    training_id: Mapped[Optional[str]] = mapped_column(
        String(64), unique=True, nullable=True
    )
    ward_id: Mapped[Optional[str]] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=True, index=True
    )
    module_name: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    status: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    score: Mapped[float] = mapped_column(Float, nullable=False)
    completed_on: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class VhsndSession(SyncMixin, Base):
    __tablename__ = "vhsnd_session"

    session_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    session_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    n_due: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    n_measured: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    n_absent: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    mode: Mapped[str] = mapped_column(String(16), nullable=False, default="LIVE")
    scale_label: Mapped[Optional[str]] = mapped_column(EncryptedText("vhsnd_session.scale_label"), nullable=True)


class VhsndWeightCheck(SyncMixin, Base):
    __tablename__ = "vhsnd_weight_checks"

    session_id: Mapped[str] = mapped_column(ForeignKey("vhsnd_session.session_id"), primary_key=True)
    ward_id: Mapped[str] = mapped_column(ForeignKey("ward.ward_id"), nullable=False, index=True)
    eligible_count: Mapped[int] = mapped_column(Integer, nullable=False)
    shifted_count: Mapped[int] = mapped_column(Integer, nullable=False)
    direction: Mapped[str] = mapped_column(String(5), nullable=False)
    samples: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False)
    completed_by: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)


class SupplyReport(SyncMixin, Base):
    __tablename__ = "supply_reports"

    report_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    month: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    note: Mapped[Optional[str]] = mapped_column(EncryptedText("supply_reports.note"), nullable=True)
    reported_by: Mapped[str] = mapped_column(
        String(64), ForeignKey("users.user_id"), nullable=False, index=True
    )
    reported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="OPEN")


class FollowupEvent(SyncMixin, Base):
    __tablename__ = "followup_events"

    event_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(ForeignKey("ward.ward_id"), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(80), nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    actor_id: Mapped[str] = mapped_column(ForeignKey("users.user_id"), nullable=False)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)


class MaternalBeneficiary(Base):
    """Isolated adult maternal beneficiary record (never mixed into child WHO/L0-L5 scoring)."""

    __tablename__ = "maternal_beneficiaries"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    ward_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("ward.ward_id"), nullable=False, index=True
    )
    beneficiary_type: Mapped[str] = mapped_column(String(16), nullable=False, default="MATERNAL")
    category: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    name: Mapped[str] = mapped_column(EncryptedText("maternal_beneficiaries.name"), nullable=False)
    name_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("maternal_beneficiaries.name_hi"), nullable=True)
    gestation_or_postpartum_label: Mapped[str] = mapped_column(EncryptedText("maternal_beneficiaries.gestation_or_postpartum_label"), nullable=False)
    gestation_or_postpartum_label_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("maternal_beneficiaries.gestation_or_postpartum_label_hi"), nullable=True)
    tier: Mapped[str] = mapped_column(String(16), nullable=False, default="GREEN")
    reason_en: Mapped[str] = mapped_column(EncryptedText("maternal_beneficiaries.reason_en"), nullable=False)
    reason_hi: Mapped[str] = mapped_column(EncryptedText("maternal_beneficiaries.reason_hi"), nullable=False)
    anc_pnc_status: Mapped[Optional[str]] = mapped_column(EncryptedText("maternal_beneficiaries.anc_pnc_status"), nullable=True)
    thr_status: Mapped[Optional[str]] = mapped_column(EncryptedText("maternal_beneficiaries.thr_status"), nullable=True)


class LactatingMother(SyncMixin, Base):
    __tablename__ = "lactating_mothers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(EncryptedText("lactating_mothers.name"), nullable=False)
    name_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("lactating_mothers.name_hi"), nullable=True)
    delivery_date: Mapped[str] = mapped_column(String(32), nullable=False)
    postpartum_days: Mapped[int] = mapped_column(Integer, nullable=False)
    delivery_type: Mapped[str] = mapped_column(String(24), nullable=False)
    delivery_place: Mapped[str] = mapped_column(String(24), nullable=False)
    linked_child_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    linked_child_name: Mapped[Optional[str]] = mapped_column(EncryptedText("lactating_mothers.linked_child_name"), nullable=True)
    linked_child_age_months: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)

    hb_g_dl: Mapped[float] = mapped_column(Float, nullable=False)
    weight_kg: Mapped[float] = mapped_column(Float, nullable=False)
    maternal_muac_cm: Mapped[float] = mapped_column(Float, nullable=False)
    bp_systolic: Mapped[int] = mapped_column(Integer, nullable=False)
    bp_diastolic: Mapped[int] = mapped_column(Integer, nullable=False)

    pnc_visits: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    early_initiation_1hr: Mapped[str] = mapped_column(String(8), nullable=False, default="Yes")
    ebf_status: Mapped[str] = mapped_column(String(24), nullable=False, default="Active")
    lactation_issues: Mapped[list[str]] = mapped_column(
        EncryptedJsonText("lactating_mothers.lactation_issues"), nullable=False, default=list,
    )

    postpartum_ifa_adherent: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    postpartum_calcium_adherent: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    thr_status: Mapped[str] = mapped_column(String(16), nullable=False, default="Received")
    extra_meal_hydration_counselled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    danger_signs: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)


class PregnantWoman(SyncMixin, Base):
    __tablename__ = "pregnant_women"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(EncryptedText("pregnant_women.name"), nullable=False)
    name_hi: Mapped[Optional[str]] = mapped_column(EncryptedText("pregnant_women.name_hi"), nullable=True)
    age: Mapped[int] = mapped_column(Integer, nullable=False)
    height_cm: Mapped[float] = mapped_column(Float, nullable=False)
    lmp_date: Mapped[str] = mapped_column(String(32), nullable=False)
    edd_date: Mapped[str] = mapped_column(String(32), nullable=False)
    gestational_weeks: Mapped[int] = mapped_column(Integer, nullable=False)
    trimester: Mapped[str] = mapped_column(String(8), nullable=False)
    hrp_flags: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)

    weight_history: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    monthly_weight_gain_kg: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    hb_g_dl: Mapped[float] = mapped_column(Float, nullable=False)
    bp_systolic: Mapped[int] = mapped_column(Integer, nullable=False)
    bp_diastolic: Mapped[int] = mapped_column(Integer, nullable=False)
    blood_sugar_mg_dl: Mapped[Optional[float]] = mapped_column(Float, nullable=True)

    anc_visits: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    td_vaccine: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    ifa_tablets_received: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    ifa_adherent: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    calcium_adherent: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    thr_status: Mapped[str] = mapped_column(String(16), nullable=False, default="Received")

    danger_signs: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)

    delivery_hospital: Mapped[str] = mapped_column(EncryptedText("pregnant_women.delivery_hospital"), nullable=False)
    emergency_transport: Mapped[str] = mapped_column(EncryptedText("pregnant_women.emergency_transport"), nullable=False, default="108")
    asha_name: Mapped[str] = mapped_column(EncryptedText("pregnant_women.asha_name"), nullable=False)
    asha_phone: Mapped[str] = mapped_column(EncryptedText("pregnant_women.asha_phone"), nullable=False)
