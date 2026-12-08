"""Shared referral slip wording and destination rules."""

import json
from pathlib import Path
from typing import Optional

from sqlalchemy.orm import Session

from app.models.core import Facility


REFERRAL_CONTEXTS = json.loads(
    (Path(__file__).resolve().parents[3] / "content" / "referral_contexts.json").read_text(encoding="utf-8")
)


def referral_status_allowed(
    db: Session,
    criteria: str,
    facility_id: Optional[str],
    ward_id: Optional[str],
    next_status: str,
    previous_status: Optional[str] = None,
) -> bool:
    if facility_id is not None and not isinstance(facility_id, str):
        return False
    context = REFERRAL_CONTEXTS.get(criteria)
    facility = db.get(Facility, facility_id) if facility_id else None
    if context and (
        facility is None or facility.type != context["type"]
        or (facility.ward_id is not None and facility.ward_id != ward_id)
    ):
        return False

    is_nrc = facility.type == "NRC" if facility else not context
    if is_nrc:
        return next_status != "COMPLETED"
    if next_status in {"ADMITTED", "DISCHARGED"}:
        return False
    if next_status == "COMPLETED":
        return previous_status in {"SENT", "COMPLETED"}
    return previous_status != "COMPLETED"
