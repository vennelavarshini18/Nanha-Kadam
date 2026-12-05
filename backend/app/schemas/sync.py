from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class SyncMetadata(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    client_uuid: str = Field(..., min_length=36, max_length=36)
    updated_at: datetime
    version: int = Field(default=1, ge=1)
    deleted_at: datetime | None = None


class SyncRecord(BaseModel):
    table: Literal[
        "children",
        "measurements",
        "attendance",
        "illness",
        "immunisation",
        "visits",
        "asha_notes",
        "actions",
        "referrals",
    ]
    client_uuid: str = Field(..., min_length=36, max_length=36)
    updated_at: datetime
    version: int = Field(default=1, ge=1)
    deleted_at: datetime | None = None
    payload: dict[str, Any]


class SyncPushRequest(BaseModel):
    device_id: str = Field(..., min_length=1, max_length=64)
    records: list[SyncRecord] = Field(default_factory=list)


class SyncPushResponse(BaseModel):
    accepted: int = 0
    conflicts: list[str] = Field(default_factory=list)
    server_ts: datetime


class SyncPullResponse(BaseModel):
    since: datetime | None = None
    records: list[SyncRecord] = Field(default_factory=list)
    server_ts: datetime
