"""Advisory L0 checks derived from existing measurement and history records."""

import json
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Iterable, Optional
from zoneinfo import ZoneInfo

from app.models.core import Illness, Measurement, Thr

_RULES = json.loads(
    (Path(__file__).resolve().parents[3] / "config" / "data_integrity.json").read_text(encoding="utf-8")
)
IST = ZoneInfo("Asia/Kolkata")


def india_timestamp(value: datetime) -> datetime:
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).astimezone(IST)


def integrity_message(code: str) -> dict[str, str]:
    return {"code": code, **_RULES["warnings"][code]}


def month_number(period: str) -> Optional[int]:
    if len(period) == 7 and period[4] == "-" and period[:4].isdigit() and period[5:].isdigit():
        month = int(period[5:])
        if 1 <= month <= 12:
            return int(period[:4]) * 12 + month
    return None


def latest_integrity_readings(
    rows: Iterable[Measurement], asof: date,
) -> list[Measurement]:
    return sorted(
        (row for row in rows if row.date <= asof and not row.is_practice and not row.deleted_at),
        key=lambda row: (row.date, india_timestamp(row.measured_at).timestamp() if row.measured_at else float("-inf"),
                         row.meas_id),
    )


def is_contextual_gain_candidate(day: date, weight: float, previous: Optional[Measurement]) -> bool:
    return bool(
        previous is not None
        and 0 <= (day - previous.date).days <= _RULES["gain_days"]
        and Decimal(str(weight)) - Decimal(str(previous.weight_kg)) > Decimal(str(_RULES["gain_kg"]))
    )


def _recent_thr_misses(rows: Iterable[Thr], day: date) -> bool:
    current = day.year * 12 + day.month
    periods: dict[int, list[Thr]] = {}
    for row in rows:
        month = month_number(row.period)
        if month is not None and current - 2 <= month <= current:
            periods.setdefault(month, []).append(row)
    newest = max(periods, default=current - 2)
    return newest >= current - 1 and all(
        periods.get(month) and all(
            row.entitled is not False and row.collected is False
            and row.miss_reason and row.miss_reason != "STOCKOUT"
            and (row.collected_on is None or row.collected_on <= day)
            for row in periods[month]
        )
        for month in (newest, newest - 1)
    )


def contextual_gain_warning(
    day: date, weight: float, previous: Optional[Measurement], thr: Iterable[Thr], illness: Iterable[Illness],
) -> Optional[dict[str, str]]:
    if not is_contextual_gain_candidate(day, weight, previous):
        return None
    recent_illness = any(
        not row.deleted_at and not getattr(row, "is_practice", False)
        and row.start <= day and (day - (row.end or row.start)).days <= _RULES["illness_days"]
        and (row.severity == "SEVERE" or row.type == "DIARRHOEA")
        for row in illness
    )
    if recent_illness or _recent_thr_misses(thr, day):
        return integrity_message("GAIN_DESPITE_THR_ILLNESS")
    return None


_RAPID_WINDOW = timedelta(minutes=3)
_RAPID_MIN_CHILDREN = 10


def rapid_entry_batches(entries: Iterable[tuple[datetime, str, str]]) -> list[dict]:
    groups = defaultdict(list)
    for entered_at, worker_id, child_id in entries:
        local = india_timestamp(entered_at)
        groups[(worker_id, local.date())].append((local, child_id))

    batches = []
    for (worker_id, _), rows in sorted(groups.items()):
        rows.sort()
        counts: Counter = Counter()
        left = 0
        best: Optional[dict] = None
        last_end: Optional[datetime] = None
        for end, child_id in rows:
            counts[child_id] += 1
            while end - rows[left][0] > _RAPID_WINDOW:
                outgoing = rows[left][1]
                counts[outgoing] -= 1
                if counts[outgoing] == 0:
                    del counts[outgoing]
                left += 1
            if len(counts) < _RAPID_MIN_CHILDREN:
                continue
            start = rows[left][0]
            candidate = dict(worker_id=worker_id, start=start, end=end, child_count=len(counts))
            if last_end is None or start > last_end:
                if best is not None:
                    batches.append(best)
                best = candidate
            elif best is not None and candidate["child_count"] > best["child_count"]:
                best = candidate
            last_end = end
        if best is not None:
            batches.append(best)
    return batches
