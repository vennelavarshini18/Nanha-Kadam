"""Ward-scoped registration and household changes, shared by HTTP and offline sync."""

from datetime import date, datetime, timedelta, timezone
from math import asin, cos, radians, sin, sqrt
from typing import Literal, Optional
from uuid import UUID, uuid4, uuid5

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.models.core import (
    Action, Child, Household, HouseholdLocationUpdate, Illness, Immunisation,
    Measurement, MeasurementAudit, Risk, RiskReason, User, Visit, Ward,
)
from app.services.auth import enforce_ward_scope
from app.services.l0_guardian import check_measurement_l0
from app.services.risk_engine import evaluate_child_risk, score_measurement_who
from app.services.thresholds import load_thresholds
from app.services.vaccines import load_uip_schedule

IST = timezone(timedelta(hours=5, minutes=30))
RECEIPT_MODELS = {Household, HouseholdLocationUpdate, Child, Measurement, Illness, Immunisation, Visit}
ACTIVE_CHILD = Child.status.is_distinct_from("MIGRATED_OUT")


class RegistrationInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class HouseholdInput(RegistrationInput):
    household_id: Optional[str] = Field(default=None, pattern=r"^hh_[A-Za-z0-9_-]+$", max_length=64)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lon: Optional[float] = Field(default=None, ge=-180, le=180)
    geo_accuracy_m: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    water_src: Optional[str] = Field(default=None, max_length=64)
    sanitation: Optional[str] = Field(default=None, max_length=64)


class IdentityInput(RegistrationInput):
    name: Optional[str] = Field(default=None, max_length=120)
    name_hi: Optional[str] = Field(default=None, max_length=120)
    gender: Literal["M", "F"]
    dob: date
    birth_weight_kg: Optional[float] = Field(default=None, ge=0.5, le=6)
    mother_name: Optional[str] = Field(default=None, max_length=120)
    father_or_guardian_name: Optional[str] = Field(default=None, max_length=120)
    caregiver_phone: Optional[str] = Field(default=None, pattern=r"^\+?[0-9]{10,15}$")
    mcp_card_verified: bool = False


class InitialMeasurement(RegistrationInput):
    measured_at: datetime
    weight_kg: float = Field(ge=1, le=35)
    length_or_height_cm: float = Field(ge=40, le=130)
    measurement_type: Literal["RECUMBENT", "STANDING"]
    muac_cm: Optional[float] = Field(default=None, ge=7, le=25)
    oedema: bool
    capture_mode: Literal["MANUAL", "VOICE"] = "MANUAL"
    visit_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    visit_lon: Optional[float] = Field(default=None, ge=-180, le=180)
    accuracy_m: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    geo_status: Literal["VERIFIED", "OUT_OF_RANGE", "GPS_UNAVAILABLE"] = "GPS_UNAVAILABLE"


class OnboardingInput(RegistrationInput):
    registration_id: UUID = Field(default_factory=uuid4)
    ward_id: str
    household: HouseholdInput
    child: IdentityInput
    measurement: InitialMeasurement
    completed_vaccines: list[str] = Field(default_factory=list, max_length=40)
    recent_illness_14d: list[Literal["DIARRHOEA", "FEVER", "COUGH"]] = Field(default_factory=list, max_length=3)


class LocationInput(RegistrationInput):
    event_id: UUID = Field(default_factory=uuid4)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    accuracy_m: float = Field(ge=0, allow_inf_nan=False)
    reason: Literal["FAMILY_SHIFTED", "INITIAL_PIN_INACCURATE"]
    expected_version: Optional[int] = Field(default=None, ge=1)


class MigrationInput(RegistrationInput):
    enrollment_status: Literal["MIGRATED_OUT"]
    reason: str = Field(min_length=1, max_length=240)
    date: date
    expected_version: Optional[int] = Field(default=None, ge=1)


def utc(dt: datetime) -> datetime:
    return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def receipt_lock(db: Session) -> None:
    # Use the same publish barrier as measurements so a concurrent pull cannot skip a receipt.
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("LOCK TABLE measurements IN ROW EXCLUSIVE MODE"))


def model_row(row):
    return {col.name: getattr(row, col.name) for col in row.__table__.columns if col.name != "received_at"}


def scoped_row(db: Session, model, key: str, actor: User, lock: bool = False):
    row = db.get(model, key, with_for_update=lock)
    if row is None or row.deleted_at is not None:
        raise HTTPException(404, "Record not found")
    enforce_ward_scope(actor, row.ward_id)
    return row


def _distance(lat: float, lon: float, household: Household) -> float:
    a = sin(radians(lat - household.lat) / 2) ** 2 + (
        cos(radians(lat)) * cos(radians(household.lat)) * sin(radians(lon - household.lng) / 2) ** 2
    )
    return 12_742_000 * asin(sqrt(min(1.0, a)))


def _visit_status(measurement: InitialMeasurement, household: Household, created_household: bool) -> str:
    cfg = load_thresholds().gps
    if household.lat is None or household.lng is None:
        return "GPS_UNAVAILABLE"
    if measurement.visit_lat is not None and measurement.visit_lon is not None:
        if measurement.accuracy_m is None or measurement.accuracy_m > cfg.max_accuracy_m:
            return "GPS_UNAVAILABLE"
        dist = _distance(measurement.visit_lat, measurement.visit_lon, household)
        return "VERIFIED" if dist <= cfg.radius_m else "OUT_OF_RANGE"
    if created_household and household.geo_accuracy_m is not None:
        return "VERIFIED"
    if measurement.accuracy_m is not None and measurement.accuracy_m <= cfg.max_accuracy_m:
        return measurement.geo_status
    return "GPS_UNAVAILABLE"


def onboard_child(db: Session, actor: User, payload: OnboardingInput, updated_at: datetime) -> dict:
    enforce_ward_scope(actor, payload.ward_id)
    if db.get(Ward, payload.ward_id) is None:
        raise HTTPException(404, "Ward not found")
    receipt_lock(db)
    key = str(payload.registration_id)
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": key})
    child_id, meas_id = f"chd_{key}", f"meas_{key}"
    existing = db.get(Child, child_id)
    if existing is not None:
        enforce_ward_scope(actor, existing.ward_id)
        if existing.client_uuid != key or existing.ward_id != payload.ward_id or db.get(Measurement, meas_id) is None:
            raise HTTPException(409, "Registration ID is already in use")
        return _registration_result(db, existing, db.get(Measurement, meas_id))

    child_data, baseline = payload.child, payload.measurement
    now = datetime.now(timezone.utc)
    measured_at = utc(baseline.measured_at)
    measured_date = measured_at.astimezone(IST).date()
    age = (measured_date - child_data.dob).days
    if not (child_data.name or child_data.name_hi):
        raise HTTPException(422, "Enter a child name")
    if not 0 <= age <= 6 * 366 or measured_date > now.astimezone(IST).date():
        raise HTTPException(422, "Invalid birth or measurement date for a child aged 0–6")
    if baseline.measurement_type != ("RECUMBENT" if age < 731 else "STANDING"):
        raise HTTPException(422, "Measurement posture does not match the child's age")
    if baseline.muac_cm is not None and age / 30.4375 < 6:
        raise HTTPException(422, "MUAC is only recorded from six months")
    schedule = {d["dose_code"]: d for d in load_uip_schedule()}
    for code in payload.completed_vaccines:
        if code not in schedule or schedule[code].get("window_start_days", schedule[code]["due_days"]) > age:
            raise HTTPException(422, "Vaccine dose does not match the child's age or schedule")

    hh_data = payload.household
    new_household = hh_data.household_id is None
    if new_household:
        has_pin = (
            hh_data.lat is not None and hh_data.lon is not None
            and hh_data.geo_accuracy_m is not None and hh_data.geo_accuracy_m <= load_thresholds().gps.max_accuracy_m
        )
        household = Household(
            household_id=f"hh_{key}", ward_id=payload.ward_id, wealth_q=3,
            head_name=child_data.mother_name or child_data.father_or_guardian_name,
            water_src=hh_data.water_src, sanitation=hh_data.sanitation, created_at=updated_at,
            lat=hh_data.lat if has_pin else None, lng=hh_data.lon if has_pin else None,
            geo_accuracy_m=hh_data.geo_accuracy_m if has_pin else None,
            geo_updated_at=updated_at if has_pin else None, geo_updated_by=actor.user_id if has_pin else None,
            geo_update_reason="INITIAL_REGISTRATION" if has_pin else None, client_uuid=key, updated_at=updated_at,
        )
        db.add(household)
        db.flush()
    else:
        household = scoped_row(db, Household, hh_data.household_id, actor)
        if household.ward_id != payload.ward_id:
            raise HTTPException(422, "Household belongs to another ward")

    birth_weight = round(child_data.birth_weight_kg, 1) if child_data.birth_weight_kg is not None else None
    child = Child(
        child_id=child_id, household_id=household.household_id, ward_id=payload.ward_id,
        name=child_data.name, name_hi=child_data.name_hi, sex=child_data.gender, dob=child_data.dob,
        birth_wt_kg=birth_weight, lbw=birth_weight is not None and birth_weight < 2.5,
        mother_name=child_data.mother_name, father_or_guardian_name=child_data.father_or_guardian_name,
        caregiver_phone=child_data.caregiver_phone, mcp_card_verified=child_data.mcp_card_verified,
        status="ACTIVE", enrolled_at=updated_at, client_uuid=key, updated_at=updated_at,
    )
    db.add(child)
    db.flush()
    meas_type = "LENGTH" if baseline.measurement_type == "RECUMBENT" else "HEIGHT"
    weight, height = round(baseline.weight_kg, 1), round(baseline.length_or_height_cm, 1)
    muac = round(baseline.muac_cm, 1) if baseline.muac_cm is not None else None
    check = check_measurement_l0(db, child_id, actor.user_id, age, weight, height, muac, updated_at)
    if check.has_blocking:
        raise HTTPException(422, {"code": "IMPLAUSIBLE_MEASUREMENT", "messages": check.blocking_errors})
    measurement = Measurement(
        meas_id=meas_id, child_id=child_id, ward_id=payload.ward_id, date=measured_date,
        measured_at=measured_at, age_days=age, age_months=round(age / 30.4375, 1),
        month_idx=1, weight_kg=weight, len_ht_cm=height, meas_type=meas_type, muac_cm=muac,
        oedema=baseline.oedema, client_uuid=key, updated_at=updated_at,
        **score_measurement_who(weight, height, child.sex, age, meas_type, muac, baseline.oedema),
    )
    db.add(measurement)
    db.flush()
    db.add(MeasurementAudit(
        meas_id=meas_id, entered_by=actor.user_id, entered_at=updated_at, accepted=True,
        entry_method="VOICE" if baseline.capture_mode == "VOICE" else "TYPED",
    ))
    published = [child, measurement]
    if new_household:
        published.append(household)
    for code in dict.fromkeys(payload.completed_vaccines):
        dose = schedule[code]
        published.append(Immunisation(
            child_id=child_id, ward_id=payload.ward_id, vaccine=code,
            imm_id=f"imm_{key}_{code}", dose_name=dose.get("vaccine_name"),
            due_age_months=dose.get("due_age_months"), due=child.dob + timedelta(days=dose["due_days"]),
            status="GIVEN", source="CARD", recorded_by=actor.user_id,
            client_uuid=str(uuid5(payload.registration_id, f"vaccine:{code}")), updated_at=updated_at,
        ))
    for code in dict.fromkeys(payload.recent_illness_14d):
        published.append(Illness(
            child_id=child_id, ward_id=payload.ward_id, ill_id=f"ill_{key}_{code}",
            start=measured_date, type=code, severity="UNKNOWN", source="CAREGIVER_REPORT",
            client_uuid=str(uuid5(payload.registration_id, f"illness:{code}")), updated_at=updated_at,
        ))
    published.append(Visit(
        visit_id=f"vis_{key}", child_id=child_id, ward_id=payload.ward_id, user_id=actor.user_id,
        planned=measured_date, actual=measured_date, type="HOME_VISIT", outcome="REGISTRATION",
        gps_status=_visit_status(baseline, household, new_household), accuracy_m=baseline.accuracy_m,
        client_uuid=key, updated_at=updated_at,
    ))
    db.add_all(published)
    db.flush()
    evaluate_child_risk(db, child_id, measured_date, persist=True)
    db.flush()
    received = datetime.now(timezone.utc)
    for row in published:
        row.received_at = received
        row.updated_at = updated_at
    # Assigning the same timestamp would otherwise trigger the model's onupdate default.
    for row in published:
        flag_modified(row, "updated_at")
    return _registration_result(db, child, measurement)


def _registration_result(db: Session, child: Child, measurement: Measurement) -> dict:
    risk = db.get(Risk, (child.child_id, measurement.date))
    reasons = db.query(RiskReason).filter_by(child_id=child.child_id, asof=measurement.date).all()
    action = db.query(Action).filter(
        Action.child_id == child.child_id, Action.deleted_at.is_(None),
        Action.status.in_(["OPEN", "ESCALATED"]),
    ).order_by(Action.created.desc(), Action.action_id).first()
    return {
        "child": {**model_row(child), "enrollment_status": child.status or "ACTIVE"},
        "household": model_row(db.get(Household, child.household_id)),
        "measurement": model_row(measurement), "risk": model_row(risk) if risk else None,
        "reasons": [model_row(reason) for reason in reasons], "action": model_row(action) if action else None,
    }


def update_location(db: Session, actor: User, household_id: str, payload: LocationInput):
    receipt_lock(db)
    household = scoped_row(db, Household, household_id, actor, lock=True)
    key = str(payload.event_id)
    previous = db.get(HouseholdLocationUpdate, key)
    if previous is not None:
        if previous.household_id != household_id or previous.actor_id != actor.user_id:
            raise HTTPException(409, "Location update ID is already in use")
        return household, previous
    if payload.expected_version is not None and household.version != payload.expected_version:
        raise HTTPException(409, "Household was updated. Refresh before moving the pin")
    if payload.accuracy_m > load_thresholds().gps.max_accuracy_m:
        raise HTTPException(422, "GPS signal is too weak to move the pin")
    now = datetime.now(timezone.utc)
    event = HouseholdLocationUpdate(
        event_id=key, client_uuid=key, ward_id=household.ward_id, household_id=household_id,
        actor_id=actor.user_id, reason=payload.reason, old_lat=household.lat, old_lon=household.lng,
        new_lat=payload.lat, new_lon=payload.lon, accuracy_m=payload.accuracy_m, updated_at=now, received_at=now,
    )
    household.lat, household.lng = payload.lat, payload.lon
    household.geo_accuracy_m, household.geo_update_reason = payload.accuracy_m, payload.reason
    household.geo_updated_at, household.geo_updated_by = now, actor.user_id
    household.received_at, household.updated_at = now, now
    household.version += 1
    db.add(event)
    db.flush()
    return household, event


def mark_migrated(db: Session, actor: User, child_id: str, payload: MigrationInput) -> Child:
    receipt_lock(db)
    child = scoped_row(db, Child, child_id, actor, lock=True)
    if child.status == "MIGRATED_OUT":
        if child.migrated_on == payload.date and child.migration_reason == payload.reason:
            return child
        raise HTTPException(409, "Child is already marked as migrated out")
    if payload.expected_version is not None and child.version != payload.expected_version:
        raise HTTPException(409, "Child record changed. Refresh before updating enrollment")
    now = datetime.now(timezone.utc)
    if not child.dob <= payload.date <= now.astimezone(IST).date():
        raise HTTPException(422, "Migration date must be between birth and today")
    child.status, child.migrated_on, child.migration_reason = "MIGRATED_OUT", payload.date, payload.reason
    child.version += 1
    child.received_at, child.updated_at = now, now
    db.flush()
    evaluate_child_risk(db, child_id, now.astimezone(IST).date(), persist=True)
    db.flush()
    return child
