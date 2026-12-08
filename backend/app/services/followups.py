"""Validate and persist role-scoped follow-up events from the offline outbox."""

from datetime import date
import json
import os
from pathlib import Path
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.core import Child, Household, User
from app.models.followups import VisitFollowupEvent
from app.schemas.sync import SyncRecord


class FollowupInput(BaseModel):
    followup_id: UUID
    stage: Literal["REPORTED", "ASSIGNED", "REMINDED", "CONFIRMED"]
    child_id: str = Field(min_length=1, max_length=64)
    note: str = Field(min_length=1, max_length=500, pattern=r"\S")
    task: Optional[str] = Field(default=None, min_length=1, max_length=240, pattern=r"\S")
    due: Optional[date] = None
    owner: Optional[Literal["AWW", "SUPERVISOR"]] = None


def _load_demo_child(db: Session, child_id: str, ward_id: str) -> Optional[Child]:
    """Register a bundled demo profile that only exists in the offline seed."""
    if not child_id.startswith(("chd_scripted_", "chd_bal_")):
        return None
    if os.getenv("DEMO_MODE", "true").lower() not in {"1", "true", "yes"}:
        return None
    bundle = Path(__file__).resolve().parents[3] / "frontend" / "public" / "seeds" / f"{ward_id}.json"
    if not bundle.is_file():
        return None
    children = json.loads(bundle.read_text(encoding="utf-8"))["tables"]["children"]
    seed = next((row for row in children if row["child_id"] == child_id and row["ward_id"] == ward_id), None)
    if not seed or seed.get("is_practice"):
        return None
    household = db.get(Household, seed["household_id"])
    if household is None or household.ward_id != ward_id:
        return None
    return Child(
        child_id=child_id, household_id=household.household_id, ward_id=ward_id,
        name=seed["name"], name_hi=seed.get("name_hi"), dob=date.fromisoformat(seed["dob"]),
        sex=seed["sex"], lbw=bool(seed.get("lbw")), is_scripted=bool(seed.get("is_scripted")),
        migrant_flag=seed.get("migrant_flag"), status=seed.get("status"),
        client_uuid=seed["client_uuid"],
    )


def accept_followup_event(db: Session, user: User, record: SyncRecord) -> bool:
    if record.version != 1 or record.deleted_at:
        return False
    try:
        event_id = str(UUID(record.client_uuid))
        event = FollowupInput.model_validate(record.payload)
    except (ValueError, ValidationError):
        return False

    # Serialize transitions for a child, including attempts from different devices.
    child = db.scalar(select(Child).where(Child.child_id == event.child_id).with_for_update())
    role_needed = "MUKHYA_SEVIKA" if event.stage in {"ASSIGNED", "REMINDED"} else "AWW"
    if child is None and event.stage == "REPORTED" and user.role == "AWW" and user.ward_id:
        child = _load_demo_child(db, event.child_id, user.ward_id)
    if (
        child is None or child.deleted_at or child.is_practice or child.status == "MIGRATED_OUT" or user.role != role_needed
        or (user.role == "AWW" and child.ward_id != user.ward_id)
    ):
        return False

    followup_id = str(event.followup_id)
    values = event.model_dump(exclude={"followup_id"})
    retry = db.get(VisitFollowupEvent, event_id)
    if retry:
        return (
            retry.actor_id == user.user_id and retry.followup_id == followup_id
            and all(getattr(retry, key) == value for key, value in values.items())
        )

    previous = {row.stage: row for row in db.scalars(
        select(VisitFollowupEvent).where(VisitFollowupEvent.followup_id == followup_id)
    )}
    if event.stage == "REPORTED":
        valid = not previous and followup_id == event_id and event.task and event.due and event.owner is None
    elif event.stage == "ASSIGNED":
        direct = not previous and followup_id == event_id and event.owner == "AWW"
        if direct:
            matching = db.scalars(select(VisitFollowupEvent).where(
                VisitFollowupEvent.child_id == child.child_id, VisitFollowupEvent.stage == "ASSIGNED",
                VisitFollowupEvent.task == event.task, VisitFollowupEvent.deleted_at.is_(None),
            )).all()
            matching_ids = [row.followup_id for row in matching]
            completed = set(db.scalars(select(VisitFollowupEvent.followup_id).where(
                VisitFollowupEvent.followup_id.in_(matching_ids), VisitFollowupEvent.stage == "CONFIRMED",
                VisitFollowupEvent.deleted_at.is_(None),
            )))
            direct = all(case_id in completed for case_id in matching_ids)
        valid = (
            (direct or (set(previous) == {"REPORTED"} and previous["REPORTED"].child_id == child.child_id))
            and event.owner and event.task and event.due
        )
    elif event.stage == "REMINDED":
        valid = ("ASSIGNED" in previous and "REMINDED" not in previous and "CONFIRMED" not in previous
                 and previous["ASSIGNED"].child_id == child.child_id and event.owner is None
                 and event.task is None and event.due is None)
    else:
        valid = (
            "ASSIGNED" in previous and "CONFIRMED" not in previous and previous["ASSIGNED"].child_id == child.child_id
            and event.owner is None and event.task is None and event.due is None
        )
    if not valid:
        return False

    db.add(child)
    db.flush()
    db.add(VisitFollowupEvent(
        event_id=event_id, client_uuid=event_id, followup_id=followup_id,
        ward_id=child.ward_id, actor_id=user.user_id, **values,
    ))
    db.flush()
    return True
