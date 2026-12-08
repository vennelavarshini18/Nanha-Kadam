"""F6 Mera Prabhaav worker impact metrics and supervisor verification service (ops_scope)."""

from __future__ import annotations

import calendar
from collections import Counter
from decimal import Decimal
import json
import logging
from datetime import date, datetime, time, timedelta, timezone
from functools import lru_cache
from pathlib import Path
import re
from threading import Lock
from time import monotonic
from typing import Any, Callable, Optional
import unicodedata
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from app.models.core import Action, Child, Illness, Measurement, MeasurementAudit, Referral, Risk, Thr, User, Visit, Ward
from app.models.derived import DqEvent, ImpactVerification, ReadinessStatus, WorkerImpactMonthly
from app.models.hero import CounsellingPlay
from app.services.cluster_agent import BANNED_TERMS
from app.services.rag import _load_kb, retrieve_guidelines
from app.services.thresholds import load_thresholds
from app.services.dq_detectors import common_weight_rounding_share, detect_heaping_share
from app.services.llm_gateway import TIMEOUTS, llm_json

_TIER_SEVERITY = {"GREEN": 0, "YELLOW": 1, "RED": 2}
_IST = ZoneInfo("Asia/Kolkata")
_COACH_FIELDS = ("feedback_hi", "feedback_en", "next_focus_hi", "next_focus_en")
_NUMBER = re.compile(r"[−+-]?\d+(?:\.\d+)?(?:,\d+)*")
_SENTENCE_END = re.compile(r"[।!?]+|\.(?!\d)")
_REJECTED_LANGUAGE = re.compile(
    r"\b(?:best|worst|top[- ]?perform\w*|rank\w*|percent\w*|underperform\w*|blam\w*|fault|failed|"
    r"(?:better|worse|higher|lower) than|compared to|other (?:wards|workers))\b|"
    + "|".join(map(re.escape, (*BANNED_TERMS, "सबसे अच्छा", "सबसे अच्छी", "सबसे खराब", "रैंक", "प्रतिशत",
                               "दोष", "गलती आपकी", "दूसरे वार्ड", "की तुलना में", "%"))),
    re.IGNORECASE,
)
_CACHE_LOCK = Lock()
_FEEDBACK_CACHE: dict[tuple[str, date], tuple[str, dict[str, Any] | None]] = {}
_CACHE_CAPACITY = 256
log = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _coach_templates() -> dict[str, Any]:
    path = Path(__file__).resolve().parents[3] / "content" / "impact_coaching.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _coach_metrics(metrics: dict[str, Any]) -> dict[str, int | float]:
    keys = (*_coach_templates()["achievements"], "yellow_to_green", "red_to_yellow",
            "on_time_pct", "on_time_streak", "actions_opened", "visits_confirmed")
    return {key: metrics[key] for key in keys if type(metrics.get(key)) in (int, float)}


def _valid_coach_text(text: Any, metrics: dict[str, Any]) -> bool:
    if not isinstance(text, str):
        return False
    normalized = unicodedata.normalize("NFKC", text).strip()
    if not normalized or len(normalized) > 480 or "\n" in normalized or _REJECTED_LANGUAGE.search(normalized):
        return False
    if len([part for part in _SENTENCE_END.split(normalized) if part.strip()]) > 2:
        return False
    allowed = {Decimal(str(value)) for value in _coach_metrics(metrics).values()}
    return all(
        "," not in number and Decimal(number.replace("−", "-")) in allowed
        for number in _NUMBER.findall(normalized)
    )


def _coach_citations(top_triggers: list[str]) -> list[dict[str, Any]]:
    primary = top_triggers[0] if top_triggers else "ROUTINE"
    focus = _coach_templates()["focus"][primary]
    known = {row["chunk_id"]: row for row in _load_kb()}
    rows = []
    for row in retrieve_guidelines(trigger=primary, query=focus["query"], top_k=2, topics=focus["topics"]):
        original = known.get(row["chunk_id"])
        if original and original["topic"] in focus["topics"]:
            rows.append({**original, **row})
    return rows


def _achievement_choices(metrics: dict[str, Any]) -> list[tuple[str, str]]:
    templates = _coach_templates()
    choices = []
    for key in templates["feedback_priority"]:
        count = metrics.get(key) or 0
        if key == "actions_closed" and (metrics.get("on_time_followups") or 0) > 0:
            continue
        if count > 0:
            standard = templates["achievements"][key]
            pair = templates["singular_achievements"].get(key, standard) if count == 1 else standard
            choices.append(tuple(text.format(count=count) for text in pair))
    return choices or [tuple(templates["empty"])]


def _first_sentence(text: str) -> str:
    end = _SENTENCE_END.search(text)
    return text[:end.end()].strip() if end else text.strip()


def generate_impact_feedback(
    metrics: dict[str, Any], ward_context: dict[str, Any], citations: list[dict[str, Any]], use_llm: bool = True,
) -> dict[str, Any]:
    focus = _coach_templates()["focus"]
    triggers = ward_context.get("top_triggers") or []
    signal_counts = ward_context.get("trigger_counts", {})
    focus_signals = {code: signal_counts[code] for code in triggers if signal_counts.get(code, 0) > 0}
    primary = triggers[0] if triggers else "ROUTINE"
    achievements = _achievement_choices(metrics)
    focus_line = tuple(focus[primary]["text"])
    focus_choices = [focus_line]
    if focus[primary].get("read_summary") and citations:
        excerpt = tuple(_first_sentence(citations[0].get(f"summary_{lang}") or "") for lang in ("hi", "en"))
        if all(_valid_coach_text(line, metrics) for line in excerpt):
            focus_choices.insert(0, tuple(f"{intro} {quote}" for intro, quote in zip(focus_line, excerpt)))

    def build(feedback: tuple[str, str], next_focus: tuple[str, str], ids: list[str], mode: str) -> dict[str, Any]:
        return {
            "top_triggers": triggers, "focus_signals": focus_signals,
            "feedback_hi": feedback[0], "feedback_en": feedback[1],
            "next_focus_hi": next_focus[0], "next_focus_en": next_focus[1],
            "citations": [row for row in citations if row["chunk_id"] in ids], "feedback_mode": mode,
        }

    citation_ids = [row["chunk_id"] for row in citations]
    summary = tuple(" ".join(sentences) for sentences in zip(*achievements[:2]))
    fallback = build(summary, focus_choices[0], citation_ids, "DETERMINISTIC_RAG")
    if not use_llm:
        return fallback

    feedback_choices = achievements + [
        tuple(f"{left} {right}" for left, right in zip(first, second))
        for first in achievements for second in achievements if first != second
    ]
    # Only server-authored operational lines and exact KB excerpts are eligible. Selecting
    # bilingual pairs also prevents the two translations from reporting different facts.
    fields = (*_COACH_FIELDS, "citation_ids")
    schema = {"type": "object", "additionalProperties": False, "required": list(fields), "properties": {
        **{key: {"type": "string", "maxLength": 480} for key in _COACH_FIELDS},
        "citation_ids": {"type": "array", "items": {"enum": citation_ids} if citation_ids else {"type": "string"},
                         "maxItems": len(citation_ids), "uniqueItems": True},
    }}

    def grounded_fields(raw: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(raw, dict) or raw.keys() != set(fields):
            raise ValueError("Invalid impact coaching fields")
        if not all(_valid_coach_text(raw[key], metrics) for key in _COACH_FIELDS):
            raise ValueError("Unsafe or ungrounded impact coaching text")
        feedback = (raw["feedback_hi"].strip(), raw["feedback_en"].strip())
        next_focus = (raw["next_focus_hi"].strip(), raw["next_focus_en"].strip())
        ids = raw["citation_ids"]
        if (feedback not in feedback_choices or next_focus not in focus_choices or not isinstance(ids, list)
                or any(not isinstance(key, str) or key not in citation_ids for key in ids)
                or len(ids) != len(set(ids)) or bool(ids) != bool(citation_ids)
                or (next_focus != focus_line and citation_ids[0] not in ids)):
            raise ValueError("Impact coaching falls outside the supplied evidence")
        return {**dict(zip(_COACH_FIELDS, (*feedback, *next_focus))), "citation_ids": ids}

    rejected = False

    def validate(raw: dict[str, Any]) -> dict[str, Any]:
        nonlocal rejected
        try:
            return grounded_fields(raw)
        except ValueError:
            rejected = True
            raise

    prompt = (
        "Select supportive ward coaching using the supplied bilingual pairs. Prefer completed follow-ups and early signals "
        "when available. Copy one achievement pair, or join two distinct pairs in the same order in both languages. Copy one next focus pair. "
        "Return only feedback_hi, feedback_en, next_focus_hi, next_focus_en and citation_ids in JSON. "
        "Use only supplied citation IDs. Never add claims, advice, identifiers, comparisons or numbers.\n"
        + json.dumps({"metrics": _coach_metrics(metrics), "ward_context": ward_context,
                      "achievement_pairs": achievements, "next_focus_pairs": focus_choices,
                      "citation_ids": citation_ids}, ensure_ascii=False)
    )
    started = monotonic()
    try:
        result = llm_json("impact_coach", prompt, schema, validate)
        if result is not None and not rejected and monotonic() - started <= TIMEOUTS["impact_coach"]:
            values = validate(result.out)
            feedback = (values["feedback_hi"], values["feedback_en"])
            if feedback in achievements and len(achievements) > 1:
                additional = next(pair for pair in achievements if pair != feedback)
                feedback = tuple(f"{first} {second}" for first, second in zip(feedback, additional))
            return build(feedback,
                         (values["next_focus_hi"], values["next_focus_en"]), values["citation_ids"], "ONLINE_LLM_RAG")
    except Exception as exc:
        log.info("Impact coaching fell back after %s", type(exc).__name__)
    return fallback


def _feedback_for_request(
    ward_id: str, metrics: dict[str, Any], context: dict[str, Any], use_llm: bool, schedule: Callable[..., Any] | None,
) -> dict[str, Any]:
    citations = _coach_citations(context["top_triggers"])
    fallback = generate_impact_feedback(metrics, context, citations, use_llm=False)
    if not use_llm or schedule is None:
        return fallback
    counts = _coach_metrics(metrics)
    if not context["top_triggers"] and not any(counts.values()):
        return fallback
    today = datetime.now(_IST).date()
    key = (ward_id, today)
    signature = json.dumps([metrics["month"], counts, context, [row["chunk_id"] for row in citations]], sort_keys=True)

    def warm_cache() -> None:
        result = generate_impact_feedback(counts, context, citations)
        with _CACHE_LOCK:
            if _FEEDBACK_CACHE.get(key) == (signature, None):
                _FEEDBACK_CACHE[key] = (signature, result)

    with _CACHE_LOCK:
        cached = _FEEDBACK_CACHE.get(key)
        if cached is not None:
            cached_signature, result = cached
            return result if result is not None and signature == cached_signature else fallback
        for expired in [entry for entry in _FEEDBACK_CACHE if entry[1] < today]:
            del _FEEDBACK_CACHE[expired]
        if len(_FEEDBACK_CACHE) >= _CACHE_CAPACITY:
            return fallback
        _FEEDBACK_CACHE[key] = (signature, None)
    schedule(warm_cache)
    return fallback


def _ensure_impact_table(db: Session) -> None:
    ImpactVerification.__table__.create(bind=db.get_bind(), checkfirst=True)


def _month_cutoff(month: Optional[str], db: Session) -> tuple[str, date]:
    if month and len(month) >= 7:
        m_str = month[:7]
    else:
        latest_dt = db.query(Measurement.date).filter(Measurement.deleted_at.is_(None)).order_by(Measurement.date.desc()).first()
        m_str = latest_dt[0].strftime("%Y-%m") if latest_dt and latest_dt[0] else "2026-10"
    try:
        yr, mo = int(m_str[:4]), int(m_str[5:7])
        last_day = calendar.monthrange(yr, mo)[1]
        return f"{yr:04d}-{mo:02d}", date(yr, mo, last_day)
    except (ValueError, IndexError):
        return "2026-10", date(2026, 10, 31)


def _meas_tier_rank(m: Measurement) -> Optional[int]:
    if m.oedema or (m.muac_cm is not None and m.muac_cm < 11.5) or (m.z_wfh is not None and m.z_wfh < -3.0):
        return 2
    if (m.muac_cm is not None and m.muac_cm < 12.5) or (m.z_wfh is not None and m.z_wfh < -2.0):
        return 1
    if m.z_wfh is not None or m.muac_cm is not None or m.weight_kg is not None:
        return 0
    return None


def _ward_context(
    db: Session, ward_id: str, worker_id: str | None, month: str, cutoff: date,
    child_ids: list[str], risk_rows: list[Risk], actions: list[Action], heaping: bool, counselling_plays: int,
) -> dict[str, Any]:
    asof = min(cutoff, datetime.now(_IST).date())
    end = datetime.combine(asof, time.max, _IST).astimezone(timezone.utc)
    active_children: dict[str, set[str]] = {}
    priorities = _coach_templates()["focus"]

    def record(trigger: str, child_id: str) -> None:
        code = trigger.upper()
        code = "SAM" if code.startswith("SAM_") else code
        code = "MAM" if code.startswith("MAM_") else code
        if code in priorities:
            active_children.setdefault(code, set()).add(child_id)

    def recorded_by(ts: datetime) -> bool:
        return (ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)) <= end

    seen_risks = set()
    for risk in risk_rows:  # Newest first as in the existing impact metric query.
        if risk.asof > asof or risk.child_id in seen_risks:
            continue
        seen_risks.add(risk.child_id)
        for trigger in [risk.l1_class, *(risk.l2_flags or [])]:
            record(trigger, risk.child_id)
    for action in actions:
        if (recorded_by(action.created) and not action.override_not_applicable
                and (action.status == "OPEN" or (action.resolved_at and not recorded_by(action.resolved_at)))):
            record(action.trigger, action.child_id)

    recent_illness = db.query(Illness.child_id).filter(
        Illness.child_id.in_(child_ids), Illness.deleted_at.is_(None), Illness.type == "DIARRHOEA",
        Illness.start.between(asof - timedelta(days=13), asof),
    ).distinct().all()
    for (child_id,) in recent_illness:
        record("DIARRHOEA", child_id)

    open_referrals = db.query(Referral.ref_id).filter(
        Referral.child_id.in_(child_ids), Referral.deleted_at.is_(None), Referral.created <= end,
        or_(Referral.status.in_(("GENERATED", "SENT", "ADMITTED")), Referral.discharged_on > asof),
    ).count()
    misses = dict(db.query(Thr.miss_reason, func.count()).filter(
        Thr.child_id.in_(child_ids), Thr.period == month, Thr.entitled.is_(True),
        or_(Thr.collected.is_(False), Thr.collected_on > asof),
        Thr.miss_reason.in_(("STOCKOUT", "FAMILY_ABSENT")),
    ).group_by(Thr.miss_reason).all())
    eligible_measurements = db.query(Measurement.meas_id).filter(
        Measurement.child_id.in_(child_ids), Measurement.deleted_at.is_(None),
        Measurement.is_practice.is_(False), Measurement.date <= asof,
    )
    dq_events = db.query(DqEvent.type, func.count()).filter(
        DqEvent.ward_id == ward_id, DqEvent.resolved.is_(False), DqEvent.detected_at <= end,
        or_(DqEvent.meas_id.is_(None), DqEvent.meas_id.in_(eligible_measurements)),
    ).group_by(DqEvent.type).all()
    unresolved_dq = sum(count for _, count in dq_events)
    heaping = heaping or any(kind == "HEAPING" for kind, _ in dq_events)
    abhyas_completed = db.query(User.abhyas_completed).filter(User.user_id == worker_id).scalar() if worker_id else None
    readiness = db.query(ReadinessStatus.status).filter(
        ReadinessStatus.user_id == worker_id, ReadinessStatus.asof <= asof,
    ).order_by(ReadinessStatus.asof.desc()).limit(1).scalar() if worker_id else None

    signals = Counter({code: len(children) for code, children in active_children.items()})
    signals["REFERRAL_OPEN"] = open_referrals
    signals["STOCKOUT"] = misses.get("STOCKOUT", 0)
    signals["SILENT_DROPOFF"] = max(signals["SILENT_DROPOFF"], misses.get("FAMILY_ABSENT", 0))
    signals["DQ_REVIEW"] = max(unresolved_dq, int(heaping))
    signals["ABHYAS"] = int(readiness == "IN_TRAINING" or (readiness is None and abhyas_completed is False))
    urgent = {"DANGER_SIGN": 0, "SAM": 1, "REFERRAL_OPEN": 2, "NRC_REFERRAL": 3}
    top = sorted((code for code in priorities if signals[code]), key=lambda code: (urgent.get(code, 4), -signals[code]))[:3]
    return {
        "top_triggers": top, "trigger_counts": {code: signals[code] for code in top},
        "referrals_open": open_referrals, "thr_stockout": misses.get("STOCKOUT", 0),
        "thr_family_absent": misses.get("FAMILY_ABSENT", 0), "unresolved_dq": unresolved_dq,
        "heaping_warning": heaping, "counselling_plays": counselling_plays,
        "abhyas_completed": abhyas_completed, "readiness": readiness if readiness in {"FIELD_READY", "IN_TRAINING"} else None,
    }


def compute_ward_impact(
    db: Session,
    ward_id: str,
    user_id: Optional[str] = None,
    month: Optional[str] = None,
    *,
    include_feedback: bool = False,
    use_llm: bool = False,
    schedule_feedback: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Compute clean non-ranking F6 impact metrics for a ward (excluding practice children)."""
    _ensure_impact_table(db)
    thresholds = load_thresholds().impact
    month_str, cutoff_date = _month_cutoff(month, db)
    month_start = cutoff_date.replace(day=1)

    ward = db.get(Ward, ward_id)
    target_uid = user_id or (ward.aww_user_id if ward else None)
    if target_uid is None:
        aww = db.query(User).filter(User.ward_id == ward_id, User.role == "AWW").first()
        target_uid = aww.user_id if aww else None

    children = (
        db.query(Child)
        .filter(
            Child.ward_id == ward_id,
            Child.is_practice.is_(False),
            Child.deleted_at.is_(None),
        )
        .all()
    )
    child_ids = [c.child_id for c in children]

    if not child_ids:
        rec_id = f"imp_{ward_id}_{month_str}"
        ver = db.query(ImpactVerification).filter(
            ImpactVerification.ward_id == ward_id, ImpactVerification.month == month_str,
            ImpactVerification.user_id == target_uid,
        ).first()
        metrics = {
            "id": ver.id if ver else rec_id,
            "user_id": target_uid,
            "ward_id": ward_id,
            "month": month_str,
            "children_followed": 0,
            "flagged_early": 0,
            "improved": 0,
            "actions_closed": 0,
            "actions_opened": 0,
            "referrals_completed": 0,
            "visits_confirmed": 0,
            "counselling_plays": 0,
            "verified_at": ver.verified_at if ver else None,
            "verified_by": ver.verified_by if ver else None,
            "praise_note": ver.praise_note if ver else None,
        }
        if include_feedback:
            context = _ward_context(db, ward_id, target_uid, month_str, cutoff_date, [], [], [], False, 0)
            metrics.update(ward_context=context, **_feedback_for_request(ward_id, metrics, context, use_llm, schedule_feedback))
        return metrics

    raw_meas_rows = (
        db.query(Measurement)
        .filter(
            Measurement.child_id.in_(child_ids),
            Measurement.deleted_at.is_(None),
            Measurement.is_practice.is_(False),
            Measurement.date <= cutoff_date,
        )
        .order_by(Measurement.date.asc())
        .all()
    )
    all_meas_ids = [m.meas_id for m in raw_meas_rows]
    flagged_meas_ids: set[str] = set()
    if all_meas_ids:
        for (mid,) in (
            db.query(MeasurementAudit.meas_id)
            .filter(
                MeasurementAudit.meas_id.in_(all_meas_ids),
                (MeasurementAudit.accepted.is_(False)) | (MeasurementAudit.guardian_msg.is_not(None)),
            )
            .all()
        ):
            flagged_meas_ids.add(mid)
        for (mid,) in (
            db.query(DqEvent.meas_id)
            .filter(DqEvent.meas_id.in_(all_meas_ids), DqEvent.resolved.is_(False))
            .all()
        ):
            if mid:
                flagged_meas_ids.add(mid)
    meas_rows = [m for m in raw_meas_rows if m.meas_id not in flagged_meas_ids]
    meas_by_child: dict[str, list[Measurement]] = {}
    for m in meas_rows:
        meas_by_child.setdefault(m.child_id, []).append(m)

    visit_rows = (
        db.query(Visit.child_id, Visit.type, Visit.actual, Visit.gps_status, Visit.gps_coaching)
        .filter(Visit.child_id.in_(child_ids), Visit.deleted_at.is_(None))
        .all()
    )
    visited_children: set[str] = set()
    visits_confirmed = 0
    for v in visit_rows:
        visited_children.add(v.child_id)
        if v.gps_status == "VERIFIED":
            visits_confirmed += 1

    risk_rows = (
        db.query(Risk)
        .filter(Risk.child_id.in_(child_ids), Risk.asof <= cutoff_date)
        .order_by(Risk.asof.desc())
        .all()
    )
    latest_risk: dict[str, Risk] = {}
    for r in risk_rows:
        if r.child_id not in latest_risk:
            latest_risk[r.child_id] = r

    children_followed = 0
    flagged_early = 0
    improved = 0
    yellow_to_green = 0
    red_to_yellow = 0
    month_weights = [float(m.weight_kg) for m in raw_meas_rows if month_start <= m.date <= cutoff_date]
    rounding_share = common_weight_rounding_share(month_weights, load_thresholds().dq.min_measurements_for_rate)
    heaping = (rounding_share is not None and rounding_share >= 0.40) or detect_heaping_share(month_weights) is not None
    for cid in child_ids:
        clean_list = meas_by_child.get(cid, [])
        if clean_list or cid in visited_children:
            children_followed += 1
        rk = latest_risk.get(cid)
        if rk and rk.l1_class == "NORMAL" and rk.tier != "GREEN":
            flagged_early += 1
        if len(clean_list) >= thresholds.min_clean_measurements:
            first_m, last_m = clean_list[0], clean_list[-1]
            if (last_m.date - first_m.date).days >= thresholds.min_days_between:
                r1 = _meas_tier_rank(first_m)
                r2 = _meas_tier_rank(last_m)
                if r2 is None and rk:
                    r2 = _TIER_SEVERITY.get(rk.tier)
                if r1 is not None and r2 is not None and r2 < r1:
                    improved += 1
            if month_start <= last_m.date and not heaping:
                prior = next((
                    m for m in reversed(clean_list[:-1])
                    if (last_m.date - m.date).days >= thresholds.min_days_between
                ), None)
                if prior is not None:
                    transition = (_meas_tier_rank(prior), _meas_tier_rank(last_m))
                    yellow_to_green += transition == (1, 0)
                    red_to_yellow += transition == (2, 1)

    actions = (
        db.query(Action)
        .filter(Action.child_id.in_(child_ids), Action.deleted_at.is_(None))
        .all()
    )
    actions_opened = len(actions)
    actions_closed = sum(1 for a in actions if a.status in {"DONE", "RE_MEASURED", "CLOSED"})
    due_this_month = [a for a in actions if month_start <= a.due <= cutoff_date]
    def finished_on_time(action: Action) -> bool:
        return bool(action.status in {"DONE", "RE_MEASURED", "CLOSED"}
                    and action.resolved_at and action.resolved_at.date() <= action.due)

    on_time = sum(finished_on_time(a) for a in due_this_month)
    on_time_streak = 0
    for action in sorted(due_this_month, key=lambda a: (a.due, a.created, a.action_id), reverse=True):
        if not finished_on_time(action):
            break
        on_time_streak += 1
    on_time_pct = round(100 * on_time / len(due_this_month)) if due_this_month else None
    eligible = {c.child_id for c in children if 0 <= (cutoff_date - c.dob).days < 1096}
    visited = {
        v.child_id for v in visit_rows
        if v.type == "HOME_VISIT" and v.actual and month_start <= v.actual <= cutoff_date
    }
    verified_visits = sum(
        1 for v in visit_rows if v.type == "HOME_VISIT" and v.actual
        and month_start <= v.actual <= cutoff_date and v.gps_status == "VERIFIED" and not v.gps_coaching
    )
    badges = []
    if on_time_pct is not None and on_time_pct >= 90:
        badges.append("TIMELY_FOLLOWUP")
    if yellow_to_green or red_to_yellow:
        badges.append("RECOVERY")
    if len(month_weights) >= load_thresholds().dq.min_measurements_for_rate and not heaping and not flagged_meas_ids:
        badges.append("MEASUREMENT_QUALITY")
    if eligible and eligible <= visited:
        badges.append("HOME_VISIT_COVERAGE")

    referrals_completed = (
        db.query(Referral)
        .filter(
            Referral.child_id.in_(child_ids),
            Referral.deleted_at.is_(None),
            Referral.status.in_(["ADMITTED", "DISCHARGED", "COMPLETED"]),
        )
        .count()
    )

    counselling_plays = (
        db.query(CounsellingPlay)
        .filter(
            CounsellingPlay.child_id.in_(child_ids),
            CounsellingPlay.completed.is_(True),
        )
        .count()
    )

    ver = (
        db.query(ImpactVerification)
        .filter(
            ImpactVerification.ward_id == ward_id, ImpactVerification.month == month_str,
            ImpactVerification.user_id == target_uid,
        )
        .first()
    )
    metrics = {
        "id": ver.id if ver else f"imp_{ward_id}_{month_str}",
        "user_id": target_uid,
        "ward_id": ward_id,
        "month": month_str,
        "children_followed": children_followed,
        "flagged_early": flagged_early,
        "improved": improved,
        "actions_closed": actions_closed,
        "actions_opened": actions_opened,
        "yellow_to_green": yellow_to_green,
        "red_to_yellow": red_to_yellow,
        "on_time_pct": on_time_pct,
        "on_time_followups": on_time,
        "on_time_streak": on_time_streak,
        "verified_visits_month": verified_visits,
        "badges": badges,
        "referrals_completed": referrals_completed,
        "visits_confirmed": visits_confirmed,
        "counselling_plays": counselling_plays,
        "verified_at": ver.verified_at if ver else None,
        "verified_by": ver.verified_by if ver else None,
        "praise_note": ver.praise_note if ver else None,
    }
    if include_feedback:
        context = _ward_context(db, ward_id, target_uid, month_str, cutoff_date, child_ids, risk_rows,
                                actions, heaping, counselling_plays)
        metrics.update(ward_context=context, **_feedback_for_request(ward_id, metrics, context, use_llm, schedule_feedback))
    return metrics


def draft_worker_praise(metrics: dict[str, Any]) -> str:
    encouragement = _coach_templates()["praise"]
    achievements = [hi for hi, _ in _achievement_choices(metrics)]
    candidates = [text for text in [
        *(f"{achievement} {encouragement}" for achievement in achievements),
        *achievements, encouragement,
    ] if _valid_coach_text(text, metrics) and len(text) <= 300]
    fallback = candidates[0]
    counts = _coach_metrics(metrics)
    counts.setdefault("on_time_pct", None)
    counts.setdefault("red_to_yellow", 0)
    schema = {
        "type": "object",
        "additionalProperties": False,
        "properties": {"praise_hi": {"type": "string", "minLength": 1, "maxLength": 300}},
        "required": ["praise_hi"],
    }

    def validate(out: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(out, dict) or out.keys() != {"praise_hi"}:
            raise ValueError("Invalid praise draft fields")
        praise = out.get("praise_hi")
        if not _valid_coach_text(praise, metrics) or praise.strip() not in candidates:
            raise ValueError("Invalid praise draft")
        return {"praise_hi": praise.strip()}

    try:
        result = llm_json(
            "impact_praise",
            "Select one supportive Hindi praise draft from the provided options. "
            "Use the anonymized context to choose, and return the chosen text unchanged as praise_hi.\n"
            + json.dumps({"metrics": counts, "ward_context": metrics.get("ward_context", {}),
                          "draft_options": candidates}, ensure_ascii=False),
            schema,
            validate,
        )
        return validate(result.out)["praise_hi"] if result else fallback
    except Exception as exc:
        log.info("Impact praise fell back after %s", type(exc).__name__)
        return fallback


def list_supervisor_impacts(
    db: Session,
    month: Optional[str] = None,
    ward_id: Optional[str] = None,
) -> tuple[str, list[dict[str, Any]]]:
    _ensure_impact_table(db)
    month_str, _ = _month_cutoff(month, db)
    q = db.query(Ward).order_by(Ward.ward_no.asc(), Ward.ward_id.asc())
    if ward_id:
        q = q.filter(Ward.ward_id == ward_id)
    wards = q.all()
    items = [
        compute_ward_impact(db, w.ward_id, user_id=w.aww_user_id, month=month_str, include_feedback=True)
        for w in wards
    ]
    return month_str, items


def verify_ward_impact(
    db: Session,
    record_id: str,
    supervisor_user_id: str,
    month: Optional[str] = None,
    praise_note: Optional[str] = None,
    verified_at: Optional[datetime] = None,
) -> dict[str, Any]:
    _ensure_impact_table(db)
    month_str, _ = _month_cutoff(month, db)

    target_ward_id: Optional[str] = None
    target_user_id: Optional[str] = None

    ver_existing = db.get(ImpactVerification, record_id)
    if ver_existing is not None:
        target_ward_id = ver_existing.ward_id
        target_user_id = ver_existing.user_id
        month_str = ver_existing.month
    else:
        user_row = db.get(User, record_id)
        if user_row and user_row.ward_id:
            target_user_id = user_row.user_id
            target_ward_id = user_row.ward_id
        else:
            ward_row = db.get(Ward, record_id)
            if ward_row:
                target_ward_id = ward_row.ward_id
                target_user_id = ward_row.aww_user_id
            elif record_id.startswith("imp_"):
                parts = record_id[4:].rsplit("_", 1)
                maybe_ward = db.get(Ward, parts[0])
                if maybe_ward:
                    target_ward_id = maybe_ward.ward_id
                    target_user_id = maybe_ward.aww_user_id
                    if len(parts) == 2 and not month:
                        month_str = parts[1][:7]

    if not target_ward_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Impact target ward not found")

    metrics = compute_ward_impact(db, target_ward_id, user_id=target_user_id, month=month_str)
    ts = verified_at or datetime.now(timezone.utc)
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    rec_key = f"imp_{target_ward_id}_{month_str}"
    clean_praise = (praise_note or "").strip() or "नियमित गृह भेंट और फॉलो-अप के लिए शाबाश!"

    row = (
        db.query(ImpactVerification)
        .filter(ImpactVerification.ward_id == target_ward_id, ImpactVerification.month == month_str)
        .first()
    )
    if row is None:
        db.add(
            ImpactVerification(
                id=rec_key,
                user_id=metrics["user_id"],
                ward_id=target_ward_id,
                month=month_str,
                verified_at=ts,
                verified_by=supervisor_user_id,
                praise_note=clean_praise,
            )
        )
    else:
        row.user_id = metrics["user_id"]
        row.verified_at = ts
        row.verified_by = supervisor_user_id
        row.praise_note = clean_praise

    if metrics["user_id"]:
        wim = db.get(WorkerImpactMonthly, (metrics["user_id"], month_str))
        if wim is None:
            db.add(
                WorkerImpactMonthly(
                    user_id=metrics["user_id"],
                    month=month_str,
                    yellow_to_green=metrics.get("yellow_to_green", 0),
                    on_time_actions=metrics.get("on_time_followups", 0),
                )
            )
        else:
            wim.yellow_to_green = metrics.get("yellow_to_green", 0)
            wim.on_time_actions = metrics.get("on_time_followups", 0)

    db.commit()
    return compute_ward_impact(db, target_ward_id, user_id=metrics["user_id"], month=month_str, include_feedback=True)
