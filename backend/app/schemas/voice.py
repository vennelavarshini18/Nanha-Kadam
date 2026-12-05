from typing import Optional
from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import IllnessType


class VoiceExtractRequest(BaseModel):
    user_id: str = Field(..., pattern=r"^usr_[A-Za-z0-9_-]+$")
    transcript_hi: str = Field(..., min_length=1)
    asr_conf: float = Field(default=1.0, ge=0.0, le=1.0)


class VoiceMeasurementExtraction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    child_ref: str
    weight_kg:Optional[float] = Field(default=None, ge=1.0, le=35.0)
    len_ht_cm:Optional[float] = Field(default=None, ge=40.0, le=130.0)
    muac_cm:Optional[float] = Field(default=None, ge=7.0, le=25.0)
    oedema:Optional[bool] = None
    symptoms: list[IllnessType] = Field(default_factory=list)
    notes_hi: str = ""
    unclear_fields: list[str] = Field(default_factory=list)


class VoiceLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    utt_id: str
    user_id: str
    ts: datetime
    transcript_hi: str
    asr_conf: float
    extracted_json: VoiceMeasurementExtraction
    confirmed: bool
    corrected_fields:Optional[list[str]] = None
