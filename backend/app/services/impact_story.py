"""Choose one dated, evidenced Impact story before any model sees it."""

from __future__ import annotations

import calendar
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from functools import lru_cache
import json
import math
from pathlib import Path
import re
from threading import Lock
from time import monotonic
from typing import Any, Callable
import unicodedata
from zoneinfo import ZoneInfo

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models.core import Action, Attendance, Child, Measurement, MeasurementAudit, Risk, SupplyReport, Visit
from app.models.derived import DqEvent
from app.models.hero import CounsellingPlay
from app.services.llm_gateway import TIMEOUTS, llm_json
from app.services.rag import retrieve_guidelines

IST = ZoneInfo("Asia/Kolkata")
_TIER = {"GREEN": 0, "YELLOW": 1, "RED": 2}
_CLOSED = {"DONE", "RE_MEASURED", "CLOSED"}
_OPEN = {"OPEN", "ESCALATED"}
_EARLY_FLAGS = {"FLATLINE", "SILENT_DROPOFF"}
_FIELDS = ("praise_hi", "praise_en", "next_step_hi", "next_step_en")
_PLACEHOLDER = re.compile(r"\{child_[12]\}")
_SENTENCE = re.compile(r"[।॥!?]+|\.(?!\d)")
_NUMBER = re.compile(r"[−+-]?\d+(?:[.,]\d+)*")
_CACHE_LOCK = Lock()
_STORY_CACHE: dict[tuple[str, date], tuple[str, dict[str, str] | None]] = {}


@lru_cache(maxsize=1)
def story_templates() -> dict[str, Any]:
    path = Path(__file__).resolve().parents[3] / "content" / "impact_stories.json"
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def _banned() -> re.Pattern[str]:
    return re.compile("|".join(
        rf"(?<![a-z]){re.escape(word)}(?![a-z])" if word.isascii() and word != "%" else re.escape(word)
        for word in story_templates()["banned_terms"]
    ), re.IGNORECASE)


@dataclass(frozen=True)
class StorySelection:
    kind: str
    facts: dict[str, str | int]
    next_step: str
    next_child: str | None
    names: dict[str, tuple[str, str]]

    def public(self) -> dict[str, Any]:
        return {"type": self.kind, "facts": self.facts, "next_step": self.next_step, "next_child": self.next_child}


def _day(ts: datetime) -> date:
    return (ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)).astimezone(IST).date()


def _first_name(value: str | None, default: str) -> str:
    parts = unicodedata.normalize("NFC", value or "").split()
    first = parts[0] if parts else ""
    if (not first or len(first) > 32 or _banned().search(first)
            or not all(unicodedata.category(char)[0] in {"L", "M"} or char in "-’'" for char in first)
            or not first[0].isalpha()):
        return default
    return first


def _recent_work(evidence: dict[str, Any], start: date, end: date) -> tuple[str, str | None, dict[str, str | int]]:
    measures_by_child: dict[str, dict[date, float]] = defaultdict(dict)
    risks_by_child: dict[str, list] = defaultdict(list)
    work_by_child: dict[str, list] = defaultdict(list)
    for row in evidence["measurements"]:
        if row["date"] <= end:
            measures_by_child[row["child_id"]][row["date"]] = row["weight_kg"]
    for row in evidence["risks"]:
        if row["asof"] <= end:
            risks_by_child[row["child_id"]].append(row)
    for row in evidence["work"]:
        if start <= row["date"] <= end:
            work_by_child[row["child_id"]].append(row)
    for rows in work_by_child.values():
        rows.sort(key=lambda row: row["date"], reverse=True)

    recovery = []
    early = []
    for child_id in sorted(evidence["names"]):
        risks = sorted(risks_by_child[child_id], key=lambda row: row["asof"])
        readings = sorted(measures_by_child[child_id].items())
        work = work_by_child[child_id]

        def record_recovery(outcome: str, before: date, after: date) -> None:
            performed = next((row for row in work if before <= row["date"] < after), None)
            if start <= after and performed:
                recovery.append((after, outcome == "TIER", child_id,
                                 {"activity": performed["kind"], "outcome": outcome}))

        if len(risks) >= 2:
            previous, latest = risks[-2:]
            if previous["tier"] in _TIER and latest["tier"] in _TIER and _TIER[latest["tier"]] < _TIER[previous["tier"]]:
                record_recovery("TIER", previous["asof"], latest["asof"])
        if len(readings) >= 3:
            first, previous, latest = readings[-3:]
            if previous[1] <= first[1] and latest[1] > previous[1]:
                record_recovery("WEIGHT_GAIN", previous[0], latest[0])

        for index, risk in enumerate(risks):
            if (risk["asof"] < start or risk["l1_class"] != "NORMAL"
                    or not _EARLY_FLAGS.intersection(risk["l2_flags"])):
                continue
            later = next((row["asof"] for row in risks[index + 1:] if row["l1_class"] in {"MAM", "SAM"}), None)
            performed = next((row for row in work if row["date"] >= risk["asof"] and (later is None or row["date"] < later)), None)
            if performed:
                facts: dict[str, str | int] = {"activity": performed["kind"]}
                if later and performed["date"] > risk["asof"]:
                    facts["days"] = (later - risk["asof"]).days
                early.append((performed["date"], risk["asof"], child_id, facts))

    if recovery:
        _, _, child_id, facts = max(recovery, key=lambda item: item[:3])
        return "RECOVERY", child_id, facts
    if early:
        _, _, child_id, facts = max(early, key=lambda item: item[:3])
        return "EARLY_CATCH", child_id, facts

    on_time = [
        row for row in evidence["actions"]
        if row["status"] in _CLOSED and row["resolved"] and not row["overridden"]
        and start <= row["resolved"] <= min(row["due"], end) and row["created"] <= row["resolved"]
    ]
    if on_time:
        example = max(on_time, key=lambda row: (row["resolved"], row["child_id"]))
        return "FOLLOW_THROUGH", example["child_id"], {"n": len(on_time)}

    gaps = [(day, kind) for day, kind in evidence["supply_gaps"] if start <= day <= end]
    if gaps:
        gap, gap_kind = max(gaps)
        responses = [row for rows in work_by_child.values() for row in rows if gap <= row["date"]]
        visits = [row for row in responses if row["kind"] == "HOME_VISIT"]
        counselled = {
            evidence["households"][row["child_id"]] for row in responses if row["kind"] == "COUNSELLING"
        }
        if visits or counselled:
            number = len(visits) if visits else len(counselled)
            return "EFFORT_UNDER_CONSTRAINT", None, {
                "n": number, "work": "VISITS" if visits else "COUNSELLING", "supply_gap": gap_kind,
            }

    measurement_days = [day for rows in measures_by_child.values() for day in rows if start <= day]
    attendance = [day for day in evidence["attendance"] if start <= day <= end]
    if len(set(measurement_days)) >= 2 and len(set(attendance)) >= 2:
        return "STEADY_WORK", None, {"measurements": len(measurement_days), "attendance": len(attendance)}
    return "FRESH_START", None, {}


def select_impact_story(evidence: dict[str, Any], end: date) -> StorySelection:
    start = end - timedelta(days=story_templates()["window_days"] - 1)
    kind, child_id, facts = _recent_work(evidence, start, end)
    due = [
        row for row in evidence["actions"]
        if row["created"] <= end and not row["overridden"]
        and (row["status"] in _OPEN or (row["resolved"] and row["resolved"] > end))
    ]
    task = min(due, key=lambda row: (row["due"], row["child_id"], row["trigger"]), default=None)
    next_id = task["child_id"] if task else child_id or min(evidence["names"], default=None)
    step = "CONTACT" if next_id else "PREPARE"
    if task:
        trigger = task["trigger"]
        if trigger in {"NRC_REFERRAL", "DANGER_SIGN", "SAM"} or trigger.startswith("SAM_"):
            step = "REFERRAL"
        elif trigger in {"FLATLINE", "DQ_REVIEW"}:
            step = "MEASUREMENT"
        elif trigger == "MISSED_VACCINE":
            step = "VACCINATION"
        elif trigger in {"SILENT_DROPOFF", "THR_FOLLOWUP", "STOCKOUT"}:
            step = "RATION"

    names = {}
    if child_id:
        names["{child_1}"] = evidence["names"][child_id]
        facts = {**facts, "child": "{child_1}"}
    token = None
    if next_id:
        token = "{child_2}" if child_id and child_id != next_id else "{child_1}"
        names[token] = evidence["names"][next_id]
    return StorySelection(kind, facts, step, token, names)


def _ward_evidence(db: Session, ward_id: str, worker_id: str | None, start: date, end: date) -> dict[str, Any]:
    start_ts = datetime.combine(start, time.min, IST).astimezone(timezone.utc)
    end_ts = datetime.combine(end, time.max, IST).astimezone(timezone.utc)
    children = db.query(Child.child_id, Child.name_hi, Child.name, Child.household_id).filter(
        Child.ward_id == ward_id, Child.deleted_at.is_(None), Child.is_practice.is_(False),
        Child.dob <= end, or_(Child.enrolled_at.is_(None), Child.enrolled_at <= end_ts),
        or_(Child.migrated_on.is_(None), Child.migrated_on > end),
    ).all()
    names = {
        cid: (_first_name(hi or en, "इस बच्चे"), _first_name(en or hi, "the child"))
        for cid, hi, en, _ in children
    }
    evidence: dict[str, Any] = {"names": names, "measurements": [], "work": [], "actions": [],
                                "risks": [], "attendance": [], "supply_gaps": [],
                                "households": {cid: household_id for cid, _, _, household_id in children}}
    if not names:
        return evidence
    ids = list(names)

    flagged = db.query(MeasurementAudit.meas_id).filter(
        MeasurementAudit.meas_id == Measurement.meas_id,
        or_(MeasurementAudit.accepted.is_(False), MeasurementAudit.guardian_msg.is_not(None)),
    ).correlate(Measurement).exists()
    unresolved = db.query(DqEvent.meas_id).filter(
        DqEvent.meas_id == Measurement.meas_id, DqEvent.resolved.is_(False), DqEvent.detected_at <= end_ts,
    ).exists()
    measurements = db.query(
        Measurement.child_id, Measurement.date, Measurement.weight_kg, MeasurementAudit.entered_by,
    ).outerjoin(MeasurementAudit, MeasurementAudit.meas_id == Measurement.meas_id).filter(
        Measurement.child_id.in_(ids), Measurement.deleted_at.is_(None),
        Measurement.is_practice.is_(False), Measurement.date <= end, ~flagged, ~unresolved,
    ).order_by(Measurement.date, Measurement.measured_at.asc().nulls_first(), Measurement.meas_id)
    first_measurement: dict[str, date] = {}
    for cid, day, weight, actor in measurements:
        if weight is not None and math.isfinite(weight) and weight > 0:
            evidence["measurements"].append({"child_id": cid, "date": day, "weight_kg": weight})
            first_day = first_measurement.setdefault(cid, day)
            if worker_id and actor == worker_id and start <= day and first_day < day:
                evidence["work"].append({"child_id": cid, "date": day, "kind": "REMEASURE"})

    if worker_id:
        for cid, day in db.query(Visit.child_id, Visit.actual).filter(
            Visit.child_id.in_(ids), Visit.user_id == worker_id, Visit.type == "HOME_VISIT",
            Visit.deleted_at.is_(None), Visit.actual.between(start, end),
        ):
            evidence["work"].append({"child_id": cid, "date": day, "kind": "HOME_VISIT"})
    for cid, ts in db.query(CounsellingPlay.child_id, CounsellingPlay.ts).filter(
        CounsellingPlay.child_id.in_(ids), CounsellingPlay.completed.is_(True), CounsellingPlay.ts.between(start_ts, end_ts),
    ):
        evidence["work"].append({"child_id": cid, "date": _day(ts), "kind": "COUNSELLING"})

    for cid, asof, tier, l1, flags in db.query(Risk.child_id, Risk.asof, Risk.tier, Risk.l1_class, Risk.l2_flags).filter(
        Risk.child_id.in_(ids), Risk.asof <= end,
    ):
        evidence["risks"].append({"child_id": cid, "asof": asof, "tier": tier, "l1_class": l1, "l2_flags": flags or []})
    for cid, created, due, resolved, status, overridden, trigger in db.query(
        Action.child_id, Action.created, Action.due, Action.resolved_at, Action.status, Action.override_not_applicable, Action.trigger,
    ).filter(Action.child_id.in_(ids), Action.deleted_at.is_(None), Action.created <= end_ts):
        evidence["actions"].append({"child_id": cid, "created": _day(created), "due": due,
                                    "resolved": _day(resolved) if resolved else None, "status": status,
                                    "overridden": overridden, "trigger": trigger})

    evidence["attendance"] = [
        day for (day,) in db.query(Attendance.date).filter(
            Attendance.child_id.in_(ids), Attendance.deleted_at.is_(None), Attendance.date.between(start, end),
        )
    ]
    evidence["supply_gaps"] = [
        (_day(ts), kind) for ts, kind in db.query(SupplyReport.reported_at, SupplyReport.kind).filter(
            SupplyReport.ward_id == ward_id, SupplyReport.deleted_at.is_(None),
            SupplyReport.kind.in_(list(story_templates()["supply_gap"])),
            SupplyReport.reported_at.between(start_ts, end_ts),
        )
    ]
    return evidence


def _praise_options(selection: StorySelection) -> list[tuple[str, str]]:
    templates = story_templates()
    facts = selection.facts
    kind = selection.kind
    if kind == "EARLY_CATCH" and "days" in facts:
        kind = "EARLY_CATCH_DAYS"
    if kind == "FOLLOW_THROUGH" and facts["n"] == 1:
        kind = "FOLLOW_THROUGH_ONE"
    rows = []
    for pair in templates["praise"][kind]:
        lines = []
        for index, template in enumerate(pair):
            values = dict(facts)
            values["child_1"] = facts.get("child", "{child_1}")
            if "activity" in facts:
                values["activity"] = templates["activity"][facts["activity"]][index]
            if "outcome" in facts:
                values["outcome"] = templates["recovery"][facts["outcome"]][index].replace("{child_1}", str(values["child_1"]))
            if "work" in facts:
                key = facts["work"]
                if facts["n"] == 1:
                    key = "VISIT" if key == "VISITS" else "ONE_COUNSELLING"
                values["work"] = templates["effort"][key][index].format(n=facts["n"])
                values["gap"] = templates["supply_gap"][facts["supply_gap"]][index]
            lines.append(template.format_map(values))
        rows.append(tuple(lines))
    return rows


def _next_options(selection: StorySelection) -> tuple[str, str]:
    text = story_templates()["next_steps"][selection.next_step]["text"]
    return tuple(line.replace("{child_1}", selection.next_child or "") for line in text)


def _render_story_text(
    raw: dict[str, Any], selection: StorySelection, allowed_praise: list[tuple[str, str]], next_step: tuple[str, str],
) -> dict[str, str]:
    if not isinstance(raw, dict) or raw.keys() != set(_FIELDS) or any(not isinstance(raw[key], str) for key in _FIELDS):
        raise ValueError("Invalid Impact story fields")

    def restore(line: str, index: int) -> str:
        return _PLACEHOLDER.sub(lambda token: selection.names.get(token[0], (token[0], token[0]))[index], line)

    text = {key: restore(raw[key].strip(), index % 2) for index, key in enumerate(_FIELDS)}
    numbers = {str(number) for number in selection.facts.values() if type(number) is int}
    for index, key in enumerate(_FIELDS):
        line = unicodedata.normalize("NFKC", text[key])
        digits = _NUMBER.findall(line)
        digit_values = {
            "".join(str(unicodedata.decimal(char)) if char.isdecimal() else char for char in number)
            for number in digits
        }
        limit, sentence_limit = (300, 2) if index < 2 else (160, 1)
        if (not line or len(line) > limit or re.search(r"[{}\r\n]", line) or _banned().search(line)
                or not digit_values <= numbers or len([part for part in _SENTENCE.split(line) if part.strip()]) > sentence_limit):
            raise ValueError("Unsafe, invented or overlong Impact story")

    # Both languages must use the same approved factual phrasing. No extra names,
    # spelled-out numbers, causal claims, or clinical advice can be inserted.
    if ((raw["praise_hi"].strip(), raw["praise_en"].strip()) not in allowed_praise
            or (raw["next_step_hi"].strip(), raw["next_step_en"].strip()) != next_step):
        raise ValueError("Impact story is outside the selected facts")
    return text


def _polish_story(selection: StorySelection, praise: list[tuple[str, str]], step: tuple[str, str]) -> dict[str, str] | None:
    schema = {"type": "object", "additionalProperties": False, "required": list(_FIELDS),
              "properties": {key: {"type": "string", "maxLength": 300 if index < 2 else 160}
                             for index, key in enumerate(_FIELDS)}}
    templates = story_templates()
    prompt = (
        "Polish the selected Anganwadi story by choosing one complete bilingual praise pair. "
        "Copy the chosen pair and the single next-step pair as supplied. "
        "Return JSON with praise_hi, praise_en, next_step_hi and next_step_en. Preserve the placeholders. "
        "The style examples are synthetic and for tone only.\n"
        + json.dumps({"story": selection.public(), "tone": templates["tone"], "style_examples": templates["style_examples"],
                      "praise_pairs": praise, "next_step_pair": step}, ensure_ascii=False)
    )
    rejected = False

    def validate(raw: dict[str, Any]) -> dict[str, str]:
        nonlocal rejected
        try:
            _render_story_text(raw, selection, praise, step)
        except ValueError:
            rejected = True
            raise
        return {key: raw[key].strip() for key in _FIELDS}

    started = monotonic()
    try:
        result = llm_json("impact_story", prompt, schema, validate)
        if result and not rejected and monotonic() - started <= TIMEOUTS["impact_story"]:
            return validate(result.out)
    except Exception:
        return None
    return None


def _cached_polish(
    ward_id: str, today: date, end: date, selection: StorySelection, praise: list[tuple[str, str]],
    step: tuple[str, str], schedule: Callable[..., Any],
) -> dict[str, str] | None:
    key = (ward_id, today)
    signature = json.dumps([end.isoformat(), selection.public()], sort_keys=True)

    def warm() -> None:
        result = _polish_story(selection, praise, step)
        with _CACHE_LOCK:
            if _STORY_CACHE.get(key) == (signature, None):
                _STORY_CACHE[key] = (signature, result)

    with _CACHE_LOCK:
        cached = _STORY_CACHE.get(key)
        if cached is not None:
            return cached[1] if cached[0] == signature else None
        for expired in [entry for entry in _STORY_CACHE if entry[1] < today]:
            del _STORY_CACHE[expired]
        if len(_STORY_CACHE) >= 256:
            return None
        _STORY_CACHE[key] = (signature, None)
    schedule(warm)
    return None


def ward_impact_story(
    db: Session, ward_id: str, worker_id: str | None, asof: date | None = None, *,
    month: str | None = None,
    schedule: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    today = datetime.now(IST).date()
    end = min(today, asof or today)
    if month:
        year, month_index = map(int, month.split("-"))
        end = min(end, date(year, month_index, calendar.monthrange(year, month_index)[1]))
    start = end - timedelta(days=story_templates()["window_days"] - 1)
    selection = select_impact_story(_ward_evidence(db, ward_id, worker_id, start, end), end)
    praise = _praise_options(selection)
    step = _next_options(selection)
    fallback = dict(zip(_FIELDS, (*praise[end.toordinal() % len(praise)], *step)))
    candidate = _cached_polish(ward_id, today, end, selection, praise, step, schedule) if schedule else None
    try:
        text = _render_story_text(candidate or fallback, selection, praise, step)
    except ValueError:
        candidate = None
        text = _render_story_text(fallback, selection, praise, step)

    specification = story_templates()["next_steps"][selection.next_step]
    citations = retrieve_guidelines(query=specification["query"], top_k=1, topics=[specification["topic"]]) if specification.get("topic") else []
    return {
        "story_type": selection.kind, "facts": selection.facts, "window_start": start, "window_end": end,
        "next_action": selection.next_step, "next_child": selection.next_child,
        **text, "citations": citations,
        "feedback_mode": "ONLINE_LLM_RAG" if candidate else "DETERMINISTIC_RAG",
    }
