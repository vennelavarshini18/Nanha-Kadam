from typing import Optional
from datetime import date, datetime
from pydantic import BaseModel, ConfigDict, Field

from app.schemas.data_integrity import DataIntegrityWarning
from app.models.enums import EntryMethod, MeasType, MuacBand, ReferralStatus, Role, Sex, TrainingStatus


class LoginRequest(BaseModel):
    user_id: str = Field(..., pattern=r"^usr_[A-Za-z0-9_-]+$")
    pin: str = Field(..., min_length=4, max_length=16)


class OfflineAccess(BaseModel):
    grant: str
    public_key: dict[str, str]


class AuthSession(BaseModel):
    user_id: str
    role: Role
    ward_id: Optional[str] = None
    demo_mode: bool
    offline_access: OfflineAccess


class LoginResponse(AuthSession):
    access_token: str
    token_type: str = "bearer"


class PinChangeRequest(BaseModel):
    current_pin: str = Field(..., min_length=4, max_length=16)
    new_pin: str = Field(..., pattern=r"^[0-9]{4,6}$")


class ChildCreate(BaseModel):
    child_id: str = Field(..., pattern=r"^chd_[A-Za-z0-9_-]+$")
    household_id: str = Field(..., pattern=r"^hh_[A-Za-z0-9_-]+$")
    ward_id: str = Field(..., pattern=r"^(wrd|ward)_[A-Za-z0-9_-]+$")
    name:Optional[str] = None
    name_hi:Optional[str] = None
    dob: date
    sex: Sex
    birth_wt_kg:Optional[float] = Field(default=None, ge=0.5, le=6.0)
    lbw: bool = False
    ebf_months:Optional[int] = Field(default=None, ge=0, le=24)
    comp_feed_start_m:Optional[int] = Field(default=None, ge=0, le=24)
    is_scripted: bool = False
    is_practice: bool = False
    synth_batch:Optional[str] = None


class ChildRead(ChildCreate):
    model_config = ConfigDict(from_attributes=True)

    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at:Optional[datetime] = None
    status: Optional[str] = None
    mother_name: Optional[str] = None
    father_or_guardian_name: Optional[str] = None
    caregiver_phone: Optional[str] = None
    mcp_card_verified: bool = False
    migrated_on: Optional[date] = None
    migration_reason: Optional[str] = None


class MeasurementCreate(BaseModel):
    meas_id: str = Field(..., pattern=r"^meas_[A-Za-z0-9_-]+$")
    child_id: str = Field(..., pattern=r"^chd_[A-Za-z0-9_-]+$")
    date: date
    age_days: int = Field(..., ge=0, le=2555)
    weight_kg: float = Field(..., ge=1.0, le=35.0)
    len_ht_cm: float = Field(..., ge=40.0, le=130.0)
    meas_type: MeasType
    muac_cm:Optional[float] = Field(default=None, ge=7.0, le=25.0)
    muac_band: Optional[MuacBand] = None
    oedema: Optional[bool] = False
    entry_method: EntryMethod = EntryMethod.TYPED
    device_id: Optional[str] = Field(default=None, max_length=64)
    edited_from: Optional[str] = None
    confirm_override: bool = False
    session_id: Optional[str] = Field(default=None, max_length=64)
    entry_mode: Optional[str] = Field(default=None, max_length=16)


class MeasurementRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    meas_id: str
    child_id: str
    date: date
    age_days: int
    weight_kg: float
    len_ht_cm: float
    meas_type: MeasType
    muac_cm: Optional[float] = None
    muac_band: Optional[MuacBand] = None
    oedema: Optional[bool] = False
    z_wfh:Optional[float] = None
    z_wfa:Optional[float] = None
    z_hfa:Optional[float] = None
    dq_flags: list[str] = Field(default_factory=list)
    guardian_warnings: list[str] = Field(default_factory=list)
    data_quality_warnings: list[DataIntegrityWarning] = Field(default_factory=list)
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at:Optional[datetime] = None


class ReferralCreate(BaseModel):
    child_id: str = Field(..., pattern=r"^chd_[A-Za-z0-9_-]+$")
    criteria: str = Field(..., min_length=2, max_length=120)
    facility_id: Optional[str] = Field(default="fac_nrc_01", max_length=64)
    status: ReferralStatus = ReferralStatus.GENERATED


class ReferralStatusUpdate(BaseModel):
    status: ReferralStatus
    admitted_on: Optional[date] = None
    discharged_on: Optional[date] = None


class ReferralRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    ref_id: str
    child_id: str
    ward_id: Optional[str] = None
    facility_id: Optional[str] = None
    created: datetime
    criteria: str
    status: ReferralStatus
    admitted_on:Optional[date] = None
    discharged_on:Optional[date] = None
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at:Optional[datetime] = None


class WardMetricsWeeklyRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    ward_id: str
    week: str
    drift_rate: float = Field(..., ge=0.0, le=1.0)
    drift_n: int = Field(..., ge=0)
    cluster_flag: bool
    thr_uptake: float = Field(..., ge=0.0, le=1.0)
    dq_flags: dict[str, int] = Field(default_factory=dict)


class DemoResetResponse(BaseModel):
    status: str = "reset"
    asof: date
    counts: dict[str, int] = Field(default_factory=dict)


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: str
    role: Role
    ward_id:Optional[str] = None
    name: str
    name_hi:Optional[str] = None
    joined_on:Optional[date] = None
    training_status: TrainingStatus
    badge_on: bool
