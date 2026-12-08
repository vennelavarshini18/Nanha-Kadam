"""Evidence-driven operational follow-ups with explicit worker observations."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
from typing import Literal, Optional

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.exc import IntegrityError

from app.schemas.thr_lifecycle import ThrPickup
from app.services.thr_lifecycle import record_pickup
from app.models.core import Action, AshaNote, Child, FollowupEvent, SupplyReport, Thr, ThrStock, User, VhsndSession, VhsndWeightCheck
from app.schemas.sync import SyncRecord
from app.services.llm_gateway import llm_json
from app.services.risk_engine import evaluate_child_risk

CHECK_STOCK = "CHECK_STOCK"
CONTACT_FAMILY = "CONTACT_FAMILY"
VERIFY_PICKUP = "VERIFY_PICKUP"
USE_EXISTING = "USE_EXISTING"
VERIFY_WEIGHING = "VERIFY_WEIGHING"
CLOSE = "CLOSE"

STOCK_AVAILABLE = "STOCK_AVAILABLE"
PICKUP_CONFIRMED = "PICKUP_CONFIRMED"

TOOLS = ("READ_THR_HISTORY", "CHECK_CENTRE_STOCK", "FIND_EXISTING_TASK", "READ_LAST_VISIT", "READ_WEIGHING_CHECK")
OPEN_STATUSES = ("OPEN", "ESCALATED")


class EventWrite(BaseModel):
    event_id: str = Field(min_length=1, max_length=64)
    case_id: str = Field(min_length=3, max_length=80)
    kind: Literal["APPROVE", "STOCK_AVAILABLE", "PICKUP_CONFIRMED"]
    asof: date
    fingerprint: str = Field(pattern=r"^[a-f0-9]{64}$")
    action: Optional[str] = None
    tools: list[str] = Field(default_factory=list, max_length=4)


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _fact(code: str, ref: Optional[str] = None, value=None) -> dict:
    return {"code": code, "ref": ref, "value": value}


def _latest_approval(events: list[FollowupEvent]) -> Optional[FollowupEvent]:
    return next((event for event in reversed(events) if event.kind == "APPROVE"), None)


def _case(case_id, ward, label, observed, allowed, events, linked_action_id=None):
    # Approvals are deliberately excluded. Approving a draft must not make it stale.
    fingerprint = _digest([case_id, observed, allowed, linked_action_id])
    latest = _latest_approval(events)
    if latest and latest.snapshot["action"] == CLOSE and allowed == [CLOSE]:
        status = "CLOSED"
    elif latest and latest.snapshot["fingerprint"] == fingerprint:
        status = "CLOSED" if latest.snapshot["action"] == CLOSE else "ACTIVE"
    else:
        status = "REVIEW"
    return {
        "case_id": case_id,
        "ward_id": ward,
        "label": label,
        "status": status,
        "fingerprint": fingerprint,
        "linked_action_id": linked_action_id,
        "approval_id": _digest([case_id, fingerprint]),
        "observation_ids": {
            kind: _digest([case_id, fingerprint, kind]) for kind in (STOCK_AVAILABLE, PICKUP_CONFIRMED)
        },
        "tools": observed,
        "allowed": allowed,
        "history": [
            {
                "event_id": event.event_id, "kind": event.kind, "actor_id": event.actor_id,
                "at": event.received_at.isoformat(),
                "action": event.snapshot.get("action"),
                "due": event.snapshot.get("due"),
                "previous_evidence": event.snapshot.get("evidence", []),
            }
            for event in events
        ],
    }


def _active_stock(period, ration_miss, stocks, reports, events):
    signals = []
    if ration_miss == "STOCKOUT":
        signals.append((period, "", True, _fact("STOCKOUT_RECORDED", period)))
    for stock in stocks:
        if stock.month < period:
            continue
        if stock.stockout_flag or stock.closing_packets == 0:
            signals.append((stock.month, "", True, _fact("STOCKOUT_RECORDED", stock.month)))
        elif stock.closing_packets is not None and stock.closing_packets > 0:
            signals.append((stock.month, "", False, _fact("STOCK_AVAILABLE", stock.month)))
    for report in reports:
        if report.month >= period and report.kind in ("STOCKOUT", "SHORT_QUANTITY"):
            signals.append((report.month, _utc_iso(report.reported_at), True, _fact("STOCKOUT_REPORTED", report.report_id)))
    for event in events:
        if event.kind == STOCK_AVAILABLE and event.snapshot["episode"] == period:
            signals.append((event.snapshot["asof"][:7], event.snapshot["observed_at"], False, _fact("STOCK_AVAILABLE", event.event_id)))
    # Within a month use the latest recorded observation or report. A same-month stockout entry wins over an aggregate count.
    return max(signals, key=lambda row: (row[0], row[1]), default=("", "", False, _fact("STOCK_UNKNOWN")))[2:]


def _utc_iso(value: datetime) -> str:
    return (value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)).isoformat()


def _month_number(period: str) -> int:
    return int(period[:4]) * 12 + int(period[5:7])


def _thr_case(child, rows, stocks, reports, actions, note, events, ward):
    if not rows:
        return None
    latest = rows[0]
    misses = []
    for index, entry in enumerate(rows):
        if entry.collected or not entry.entitled or _month_number(latest.period) - _month_number(entry.period) != index:
            break
        misses.append(entry)
    approval = _latest_approval(events)
    if len(misses) < 2 and (not approval or (approval.snapshot["action"] == CLOSE and misses)):
        return None

    episode = latest.period
    confirmed = next(
        (event for event in reversed(events)
         if event.kind == PICKUP_CONFIRMED and event.snapshot.get("episode") == episode),
        None,
    )
    blocked, stock_fact = _active_stock(episode, latest.miss_reason, stocks, reports, events)
    history = [_fact("MISSED_PICKUPS", episode, len(misses))]
    if confirmed:
        history.append(_fact(PICKUP_CONFIRMED, confirmed.event_id))
    elif latest.collected:
        history.append(_fact("PICKUP_RECORDED", latest.thr_id or episode))
    elif latest.miss_reason in ("FAMILY_ABSENT", "REFUSED", "MIGRATED"):
        history.append(_fact("FAMILY_BARRIER_RECORDED", latest.thr_id or episode))
    else:
        history.append(_fact("PICKUP_REASON_UNKNOWN"))

    linked = next((action for action in actions if "THR" in action.action_code), None)
    if latest.collected or confirmed:
        allowed = [CLOSE]
    elif blocked:
        allowed = [CHECK_STOCK]
    elif linked:
        allowed = [USE_EXISTING]
    elif latest.miss_reason in ("FAMILY_ABSENT", "REFUSED", "MIGRATED") or stock_fact["code"] == "STOCK_AVAILABLE":
        allowed = [CONTACT_FAMILY]
    else:
        allowed = [VERIFY_PICKUP, CONTACT_FAMILY]

    case = _case(
        f"thr:{child.child_id}", ward, child.name or child.name_hi or child.child_id,
        {
            "READ_THR_HISTORY": history,
            "CHECK_CENTRE_STOCK": [stock_fact],
            "FIND_EXISTING_TASK": [_fact("EXISTING_THR_TASK", linked.action_id) if linked else _fact("NO_THR_TASK")],
            "READ_LAST_VISIT": [_fact("LAST_VISIT_NOTE", note.note_id) if note else _fact("NO_RECENT_VISIT_NOTE")],
        }, allowed, events, linked.action_id if linked else None,
    )
    if allowed == [USE_EXISTING]:
        case["linked_due"] = linked.due.isoformat()
    return case


def review_cases(db, ward: str, asof: date, only_case: Optional[str] = None) -> list[dict]:
    """Read the ward's source records. A targeted review uses the same evidence as discovery."""
    since_month = (asof - timedelta(days=100)).isoformat()[:7]
    month = asof.isoformat()[:7]
    event_query = db.query(FollowupEvent).filter(FollowupEvent.ward_id == ward)
    if only_case:
        event_query = event_query.filter(FollowupEvent.case_id == only_case)
    event_groups = defaultdict(list)
    for event in event_query.order_by(FollowupEvent.received_at, FollowupEvent.event_id):
        if event.snapshot["asof"] <= asof.isoformat():
            event_groups[event.case_id].append(event)

    cases = []
    if not only_case or only_case.startswith("thr:"):
        children = db.query(Child).filter(
            Child.ward_id == ward, Child.deleted_at.is_(None), Child.is_practice.is_(False),
            Child.status.is_distinct_from("MIGRATED_OUT"),
            (Child.status == "ACTIVE") | Child.status.is_(None),
        )
        if only_case:
            children = children.filter(Child.child_id == only_case[4:])
        children = {child.child_id: child for child in children}
        if children:
            rations = defaultdict(list)
            qry = db.query(Thr).filter(
                Thr.child_id.in_(children), Thr.period <= month,
                (Thr.collected_on <= asof) | Thr.collected_on.is_(None),
            )
            # Keep recent episodes and any historical episode the worker already approved.
            tracked = [case_id[4:] for case_id in event_groups if case_id.startswith("thr:")]
            qry = qry.filter((Thr.period >= since_month) | Thr.child_id.in_(tracked))
            for row in qry.order_by(Thr.period.desc()):
                if len(row.period) == 7 and row.period[:4].isdigit() and row.period[5:7].isdigit() and row.period[4] == "-":
                    rations[row.child_id].append(row)
            stocks = db.query(ThrStock).filter(ThrStock.ward_id == ward, ThrStock.month.between(since_month, month)).all()
            reports = db.query(SupplyReport).filter(
                SupplyReport.ward_id == ward, SupplyReport.month.between(since_month, month),
                SupplyReport.deleted_at.is_(None), SupplyReport.status == "OPEN",
            ).order_by(SupplyReport.reported_at).all()
            actions = defaultdict(list)
            for row in db.query(Action).filter(
                Action.child_id.in_(children), Action.status.in_(OPEN_STATUSES), Action.deleted_at.is_(None),
            ).order_by(Action.due, Action.action_id):
                actions[row.child_id].append(row)
            notes = {}
            for note in db.query(AshaNote).filter(
                AshaNote.child_id.in_(children), AshaNote.deleted_at.is_(None),
                AshaNote.date.between(asof - timedelta(days=60), asof),
            ).order_by(AshaNote.date.desc(), AshaNote.note_id):
                notes.setdefault(note.child_id, note)
            for child_id, rows in rations.items():
                item = _thr_case(
                    children[child_id], rows, stocks, reports, actions[child_id],
                    notes.get(child_id), event_groups[f"thr:{child_id}"], ward,
                )
                if item:
                    cases.append(item)

    if not only_case or only_case.startswith("weigh:"):
        checks = db.query(VhsndWeightCheck, VhsndSession).join(
            VhsndSession, VhsndWeightCheck.session_id == VhsndSession.session_id,
        ).filter(
            VhsndWeightCheck.ward_id == ward, VhsndWeightCheck.deleted_at.is_(None),
            VhsndSession.ward_id == ward, VhsndSession.deleted_at.is_(None), VhsndSession.session_date <= asof,
        )
        if only_case:
            checks = checks.filter(VhsndWeightCheck.session_id == only_case[6:])
        for check, session in checks:
            case_id = f"weigh:{session.session_id}"
            prior = event_groups[case_id]
            if check.completed_by and not prior:
                continue
            if session.session_date < asof - timedelta(days=100) and not prior:
                continue
            cases.append(_case(
                case_id, ward, f"{session.session_date} · {session.scale_label or session.session_id}",
                {"READ_WEIGHING_CHECK": [
                    _fact("REPEAT_WEIGHTS_SAVED" if check.completed_by else "REPEAT_WEIGHTS_PENDING", session.session_id),
                ]},
                [CLOSE if check.completed_by else VERIFY_WEIGHING], prior,
            ))
    next_due = (asof + timedelta(days=2)).isoformat()
    for case in cases:
        case["proposed_due"] = None if case["allowed"] == [CLOSE] else case.get("linked_due", next_due)
    return sorted(cases, key=lambda item: (item["status"] == "CLOSED", item["case_id"]))


def _run_model(prompt: str, key: str, choices: tuple[str, ...]):
    schema = {
        "type": "object", "required": [key], "additionalProperties": False,
        "properties": {key: {"type": "string", "enum": list(choices)}},
    }

    def validate(raw):
        if raw.get(key) not in choices:
            raise ValueError("Choice outside approved follow-up options")
        return {key: raw[key]}

    return llm_json("followup_agent", prompt, schema, validate)


def plan_case(case: dict) -> dict:
    """An optional model chooses one read tool first, then a permitted draft action.

    The gateway receives normalized evidence codes only. Source IDs and user notes stay local.
    """
    evidence = case["tools"]
    safe_tools = tuple(evidence)
    allowed = tuple(case["allowed"])
    first = _run_model(
        "Choose the first read tool for this operational follow-up review. "
        f"Available tools: {json.dumps(safe_tools)}. Return only the tool choice.", "tool", safe_tools,
    )
    if first is None:
        return {"action": allowed[0], "mode": "RULES", "tools": list(safe_tools)}

    first_tool = first.out["tool"]
    executed = [first_tool, *(tool for tool in safe_tools if tool != first_tool)]
    observations = {tool: [fact["code"] for fact in evidence[tool]] for tool in executed}
    decision = _run_model(
        "You draft one operational task for an Anganwadi worker. Choose a code from the allowed actions. "
        "Prefer VERIFY_PICKUP for an uncertain record, especially when a recent visit note can be checked. "
        "Prefer CONTACT_FAMILY when the next practical step is to ask the family directly. "
        f"Read-only tool results: {json.dumps(observations)}. Allowed actions: {json.dumps(allowed)}. "
        "Return only the action choice. Never give clinical advice or change clinical records.", "action", allowed,
    )
    return {
        "action": decision.out["action"] if decision else allowed[0],
        "mode": "AI" if decision else "RULES",
        "tools": executed,
    }


def accept_event(db, user: User, record: SyncRecord) -> bool:
    if user.role != "AWW" or not user.ward_id or record.deleted_at or record.version != 1:
        return False
    try:
        entry = EventWrite.model_validate(record.payload)
    except ValidationError:
        return False
    if entry.asof > datetime.now(timezone.utc).date() + timedelta(days=1):
        return False
    previous = db.get(FollowupEvent, entry.event_id)
    if previous:
        return (previous.ward_id, previous.case_id, previous.kind) == (user.ward_id, entry.case_id, entry.kind)

    case = next(iter(review_cases(db, user.ward_id, entry.asof, entry.case_id)), None)
    if not case or case["fingerprint"] != entry.fingerprint:
        return False
    snapshot = {"asof": entry.asof.isoformat(), "fingerprint": entry.fingerprint}
    received = datetime.now(timezone.utc)
    if entry.kind == "APPROVE":
        if entry.event_id != case["approval_id"] or entry.action not in case["allowed"] or case["status"] != "REVIEW":
            return False
        if sorted(entry.tools) != sorted(case["tools"]) or any(tool not in TOOLS for tool in entry.tools):
            return False
        snapshot.update(
            action=entry.action, due=case["proposed_due"],
            evidence=[fact for tool in entry.tools for fact in case["tools"][tool]], tools=entry.tools,
            linked_action_id=case["linked_action_id"],
        )
    else:
        # These are explicit observations from the worker, scoped to this follow-up.
        if case["status"] != "ACTIVE" or not entry.case_id.startswith("thr:"):
            return False
        approved = case["history"][-1]["action"]
        if entry.kind == STOCK_AVAILABLE and approved != CHECK_STOCK:
            return False
        if entry.kind == PICKUP_CONFIRMED and approved not in (CONTACT_FAMILY, VERIFY_PICKUP, USE_EXISTING):
            return False
        if entry.event_id != _digest([entry.case_id, entry.fingerprint, entry.kind]):
            return False
        snapshot["episode"] = case["tools"]["READ_THR_HISTORY"][0]["ref"]
        snapshot["observed_at"] = min(_utc_iso(record.updated_at), received.isoformat())

    event = FollowupEvent(
        event_id=entry.event_id, ward_id=user.ward_id, case_id=entry.case_id, kind=entry.kind,
        actor_id=user.user_id, snapshot=snapshot, received_at=received,
        updated_at=received, client_uuid=record.client_uuid, version=1,
    )
    try:
        with db.begin_nested():
            if entry.kind == PICKUP_CONFIRMED:
                ration = db.query(Thr).filter(
                    Thr.child_id == entry.case_id[4:], Thr.period == snapshot["episode"],
                    Thr.ward_id == user.ward_id, Thr.entitled.is_(True),
                ).populate_existing().with_for_update().first()
                if ration is None:
                    return False
                if ration.collected:
                    previous = db.get(FollowupEvent, entry.event_id)
                    return bool(previous and (previous.ward_id, previous.case_id, previous.kind)
                                == (user.ward_id, entry.case_id, entry.kind))
                snapshot["previous_miss_reason"] = ration.miss_reason
                record_pickup(db, user, ThrPickup(child_id=ration.child_id, cycle_month=ration.period,
                                                   collected_on=entry.asof), allow_previous_cycle=True)
            db.add(event)
            db.flush()
            if entry.kind == PICKUP_CONFIRMED:
                evaluate_child_risk(db, ration.child_id, entry.asof, persist=True)
    except IntegrityError:
        winner = db.get(FollowupEvent, entry.event_id)
        return bool(winner and (winner.ward_id, winner.case_id, winner.kind) == (user.ward_id, entry.case_id, entry.kind))
    return True
