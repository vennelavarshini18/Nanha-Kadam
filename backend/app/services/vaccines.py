"""Pure UIP vaccination schedule evaluation (F3)."""

from __future__ import annotations

import json
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from app.models.core import Immunisation
from app.models.enums import ImmunisationStatus

PROJECT_ROOT = Path(__file__).resolve().parents[3]
UIP_SCHEDULE_PATH = PROJECT_ROOT / "content" / "uip_schedule.json"
DEFAULT_GRACE_DAYS = 14


@lru_cache(maxsize=1)
def load_uip_schedule() -> list[dict[str, Any]]:
    if not UIP_SCHEDULE_PATH.exists():
        return []
    with UIP_SCHEDULE_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def vaccine_status(
    dob: Optional[date],
    dose: dict[str, Any],
    given_on: Optional[date] = None,
    source: Optional[str] = None,
    asof: Optional[date] = None,
    grace_days: int = DEFAULT_GRACE_DAYS,
) -> str:
    """Pure, deterministic classification of a single UIP vaccine dose."""
    if given_on is not None and (asof is None or given_on <= asof):
        return ImmunisationStatus.GIVEN.value
    if given_on is not None:
        source = None
    if source == "UNKNOWN":
        return ImmunisationStatus.UNKNOWN.value
    if dob is None or asof is None:
        return ImmunisationStatus.UNKNOWN.value

    start_days = dose.get("window_start_days", dose.get("due_days"))
    if start_days is None:
        return ImmunisationStatus.UNKNOWN.value
    end_days = dose.get("window_end_days", start_days)

    due_date = dob + timedelta(days=int(start_days))
    end_date = dob + timedelta(days=int(end_days) + int(grace_days))

    if asof < due_date:
        return ImmunisationStatus.UPCOMING.value
    if asof <= end_date:
        return ImmunisationStatus.DUE.value
    return ImmunisationStatus.OVERDUE.value


def evaluate_child_schedule(
    dob: Optional[date],
    records: list[Immunisation],
    asof: date,
    grace_days: int = DEFAULT_GRACE_DAYS,
) -> list[dict[str, Any]]:
    """Evaluate full UIP schedule for a child, merging recorded immunisation events."""
    schedule = load_uip_schedule()
    by_code: dict[str, Immunisation] = {}
    for record in records:
        given_at = record.given or (record.due if record.status == ImmunisationStatus.GIVEN.value else None)
        if record.deleted_at is None and (given_at is None or given_at <= asof):
            by_code[record.vaccine] = record
    seen_codes: set[str] = set()
    items: list[dict[str, Any]] = []

    for dose in schedule:
        code = dose["dose_code"]
        seen_codes.add(code)
        rec = by_code.get(code)
        given_on = rec.given if rec is not None else None
        rec_source = None
        if rec is not None:
            rec_source = rec.source or (
                ImmunisationStatus.UNKNOWN.value
                if rec.status == ImmunisationStatus.UNKNOWN.value
                else None
            )
            if rec.status == ImmunisationStatus.GIVEN.value and given_on is None:
                # Legacy seeded row marked GIVEN without explicit date
                given_on = rec.due

        status_val = vaccine_status(
            dob=dob,
            dose=dose,
            given_on=given_on,
            source=rec_source,
            asof=asof,
            grace_days=grace_days,
        )
        due_dt = (
            dob + timedelta(days=int(dose.get("due_days", 0)))
            if dob is not None
            else (rec.due if rec is not None else None)
        )
        items.append(
            {
                "dose_code": code,
                "vaccine_name": dose.get("vaccine_name", code),
                "name_hi": dose.get("name_hi", code),
                "due_age_months": dose.get("due_age_months"),
                "due_label_hi": dose.get("due_label_hi"),
                "due_date": due_dt,
                "given_date": rec.given if rec is not None else None,
                "status": status_val,
                "source": rec.source if rec is not None else None,
                "recorded_by": rec.recorded_by if rec is not None else None,
                "imm_id": rec.imm_id if rec is not None else None,
                "schedule_source": dose.get("source"),
            }
        )

    # Preserve any non-schedule legacy immunisation rows
    for code, rec in by_code.items():
        if code in seen_codes:
            continue
        items.append(
            {
                "dose_code": code,
                "vaccine_name": rec.dose_name or code,
                "name_hi": rec.dose_name or code,
                "due_age_months": rec.due_age_months,
                "due_label_hi": None,
                "due_date": rec.due,
                "given_date": rec.given,
                "status": rec.status,
                "source": rec.source,
                "recorded_by": rec.recorded_by,
                "imm_id": rec.imm_id,
                "schedule_source": None,
            }
        )

    return items
