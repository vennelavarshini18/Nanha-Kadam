"""Grounded RAG service over /content/guideline_kb.json and /content/action_library.json."""

from __future__ import annotations

from datetime import date, datetime
import json
import logging
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.schemas.risk import GuidelineSnippetRead
from app.services.cluster_agent import BANNED_TERMS
from app.services.poochhiye_intent import (
    PoochhiyeIntent, WeightCount, detect_poochhiye_intent, guideline_topics, normalize_question,
    requested_age_months, requested_child_name, weight_count_copy,
)
from app.services.poochhiye_ward import (
    IST, tool_child_record, tool_ward_queue_snapshot, tool_ward_thr_supply, tool_ward_vaccines_illness,
    tool_ward_weight_count,
)
from app.services.thresholds import PoochhiyeThresholds, load_thresholds

PROJECT_ROOT = Path(__file__).resolve().parents[3]
KB_PATH = PROJECT_ROOT / "content" / "guideline_kb.json"
ACTION_LIB_PATH = PROJECT_ROOT / "content" / "action_library.json"
log = logging.getLogger(__name__)

_TRIGGER_KEYWORDS: dict[str, set[str]] = {
    "SAM": {"sam", "nrc", "oedema", "appetite", "cmam", "गंभीर"},
    "SAM_WHZ": {"sam", "nrc", "whz", "cmam", "गंभीर"},
    "SAM_OEDEMA": {"sam", "oedema", "nrc", "सूजन"},
    "NRC_REFERRAL": {"nrc", "sam", "discharge", "followup", "एनआरसी"},
    "MAM": {"mam", "मध्यम", "पोषण", "आहार"},
    "FLATLINE": {"flatline", "growth", "falting", "velocity", "वजन", "स्तनपान", "आहार"},
    "SILENT_DROPOFF": {"thr", "dropoff", "iycf", "आहार", "पोषाहार", "गृह"},
    "HCM_DROPOFF": {"hcm", "awc", "आंगनवाड़ी", "भोजन"},
    "MISSED_VACCINE": {"vaccine", "immunisation", "uip", "टीका"},
    "DIARRHOEA": {"diarrhoea", "ors", "zinc", "दस्त", "ओआरएस"},
}


def _read_content_rows(default_path: Path) -> list[dict[str, Any]]:
    override = os.getenv("CONTENT_DIR", "").strip()
    path = PROJECT_ROOT / override / default_path.name if override else default_path
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise ValueError("Expected a list of objects")
        return rows
    except (OSError, ValueError) as exc:
        log.error("Poochhiye could not load %s from %s (%s)", path.name, path.parent, type(exc).__name__)
        return []


@lru_cache(maxsize=1)
def _load_kb() -> list[dict[str, Any]]:
    chunks = []
    invalid_count = 0
    for row in _read_content_rows(KB_PATH):
        if any(not isinstance(row.get(field), str) or not row[field].strip()
               for field in GuidelineSnippetRead.model_fields if field != "score"):
            invalid_count += 1
            continue
        chunks.append(row)
    if invalid_count:
        log.error("Poochhiye rejected %s malformed guideline chunks", invalid_count)
    if not chunks:
        log.error("Poochhiye guidebook is unavailable. Check CONTENT_DIR and guideline_kb.json.")
    return chunks


def guideline_kb_chunk_count() -> int:
    return len(_load_kb())


@lru_cache(maxsize=1)
def _load_actions() -> dict[str, dict[str, Any]]:
    return {row["action_code"]: row for row in _read_content_rows(ACTION_LIB_PATH)
            if all(isinstance(row.get(field), str) and row[field] for field in (
                "action_code", "action_title_hi", "action_detail_hi",
            ))}


def _age_band_matches(chunk_band: str, target_band: Optional[str]) -> float:
    if not target_band:
        return 0.0
    cb = (chunk_band or "").upper()
    tb = target_band.upper()
    if cb == tb:
        return 3.0
    if cb in {"ALL", "0_59M", "0_72M"}:
        return 1.5
    if cb == "6_59M" and tb in {"6_24M", "24_36M", "36_72M"}:
        return 2.5
    return 0.0


def _tokenize(text: str) -> set[str]:
    return {t for t in re.split(r"[^\w\u0900-\u097F]+", text.lower()) if len(t) >= 2}


def retrieve_guidelines(
    age_band: Optional[str] = None,
    trigger: Optional[str] = None,
    query: Optional[str] = None,
    top_k: int = 3,
    *,
    topics: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Retrieve top-k MoHFW/MoWCD guideline chunks grounded in guideline_kb.json."""
    kb = _load_kb()
    if not kb:
        return []

    trig_tokens: set[str] = set()
    if trigger:
        t_up = trigger.upper()
        for key, kws in _TRIGGER_KEYWORDS.items():
            if key in t_up or t_up in key:
                trig_tokens |= kws
        trig_tokens |= _tokenize(trigger)

    query_tokens = _tokenize(query) if query else set()

    scored: list[tuple[float, dict[str, Any]]] = []
    for chunk in kb:
        if topics is not None and chunk.get("topic") not in topics:
            continue
        score = _age_band_matches(str(chunk.get("age_band", "")), age_band)
        haystack = " ".join(
            [
                str(chunk.get("chunk_id", "")),
                str(chunk.get("topic", "")),
                str(chunk.get("title_hi", "")),
                str(chunk.get("content_hi", "")),
            ]
        )
        chunk_tokens = _tokenize(haystack)
        if trig_tokens:
            score += 1.8 * len(trig_tokens & chunk_tokens)
        if query_tokens:
            score += 1.5 * len(query_tokens & chunk_tokens)

        scored.append(
            (
                score,
                {
                    "chunk_id": str(chunk["chunk_id"]),
                    "topic": str(chunk.get("topic", "")),
                    "age_band": str(chunk.get("age_band", "")),
                    "title_hi": str(chunk.get("title_hi", "")),
                    "content_hi": str(chunk.get("content_hi", "")),
                    "source": str(chunk.get("source", "")),
                    "score": round(score, 2),
                },
            )
        )

    scored.sort(key=lambda item: (-item[0], item[1]["chunk_id"]))
    return [item[1] for item in scored[: max(1, top_k)]]


def get_grounded_action_advice(
    action_code: str,
    age_band: Optional[str] = None,
    trigger: Optional[str] = None,
    top_k: int = 2,
) -> dict[str, Any]:
    """Return action text from action_library.json + grounded guideline citations."""
    actions = _load_actions()
    act = actions.get(action_code)
    eff_band = age_band or (act.get("age_band") if act else None)
    eff_trigger = trigger or (act.get("trigger") if act else None) or action_code

    citations = retrieve_guidelines(age_band=eff_band, trigger=eff_trigger, top_k=top_k)
    return {
        "action_code": action_code,
        "age_band": eff_band,
        "trigger": eff_trigger,
        "action_title_hi": act["action_title_hi"] if act else "नियमित वृद्धि निगरानी और परामर्श करें",
        "action_detail_hi": act["action_detail_hi"] if act else "नजदीकी आंगनवाड़ी केंद्र पर नियमित वजन और पोषण परामर्श जारी रखें।",
        "citations": citations,
    }


POOCHHIYE_REFUSAL_HI = "इस सवाल के लिए वार्ड रिकॉर्ड या गाइडबुक में भरोसेमंद जानकारी नहीं मिली।"
POOCHHIYE_REFUSAL_EN = "I couldn't find matching ward records or guidebook guidance for this question."

_TOPIC_CHUNKS = guideline_topics()
_QUEUE_TOPICS = {"queue", "referrals", "visits", "readiness", "meals"}
_HEALTH_RECORD_TOPICS = {"vaccines", "diarrhoea", "fever"}
_BANNED = re.compile("|".join(map(re.escape, BANNED_TERMS)), re.IGNORECASE)
_CHILD_PLACEHOLDER = re.compile(r"\{child_[1-9]\d*\}")


def _refusal(ward_id: Optional[str], *, degraded: bool = False) -> dict[str, Any]:
    return {"ward_id": ward_id, "ward_facts": {}, "trace": [], "citations": [],
            "mode": "REFUSED", "refused": True, "grounded": False, "degraded": degraded,
            "answer_hi": POOCHHIYE_REFUSAL_HI, "answer_en": POOCHHIYE_REFUSAL_EN, "provider_used": None}


def _age_range(band: Optional[str]) -> Optional[tuple[int, int]]:
    match = re.fullmatch(r"(\d+)_(\d+)M", (band or "").upper())
    if not match:
        return None
    start, end = map(int, match.groups())
    return start, end + (1 if end == 59 else 0)


def tool_search_kb(
    question: str, age_band: Optional[str], gate: float, *,
    intent: Optional[PoochhiyeIntent] = None, max_snippets: int = 2,
) -> list[dict[str, Any]]:
    intent = intent or detect_poochhiye_intent(question)
    topics = set(intent.clinical)
    age = requested_age_months(question)
    target_age = (age, age + 1) if age is not None else _age_range(age_band)
    normalized = normalize_question(question)
    if "feeding" in topics and target_age is None:
        if set(normalized.split()) & {"ebf", "breastfeeding", "breastfeed", "स्तनपान", "stanpan", "दूध", "doodh"}:
            target_age = (0, 6)
        else:
            topics.remove("feeding")
    if "post_discharge" in topics:
        topics.difference_update({"referrals", "discharge"})
    elif "discharge" in topics:
        topics.discard("referrals")
    if "conversion" in topics or "quality" in topics:
        topics.discard("measurement")
    candidates = {chunk_id for topic in topics for chunk_id in _TOPIC_CHUNKS[topic]}
    if "muac" in topics and target_age and target_age[1] <= 6:
        candidates.add("KB_03_SAM_0_6M")
    if intent.danger_sign:
        # A danger-sign answer needs an applicable referral step. General guidance alone is insufficient.
        if "sam" in topics:
            candidates.add("KB_04_NRC_ADMISSION")
        candidates.intersection_update({"KB_04_NRC_ADMISSION", "KB_11_WHO_OEDEMA_CHECK"})
    if not candidates:
        return []

    query_tokens = set(normalized.split())
    matches = []
    for row in _load_kb():
        if row["chunk_id"] not in candidates or (intent.danger_sign and not (row.get("referral_hi") and row.get("referral_en"))):
            continue
        band = _age_range(row.get("age_band"))
        if band and target_age and (band[0] >= target_age[1] or target_age[0] >= band[1]):
            continue
        text = " ".join(row.get(field, "") or "" for field in ("title_hi", "content_hi", "content_en"))
        tokens = set(normalize_question(text).split())
        # The topic classifier establishes relevance; whole-token overlap ranks matches within that topic.
        score = round(0.50 + 0.50 * len(query_tokens & tokens) / max(1, len(query_tokens)), 4)
        if score >= gate:
            matches.append({**row, "score": score})
    return sorted(matches, key=lambda row: (-row["score"], row["chunk_id"]))[:max_snippets]


def _ward_statements(
    facts: dict, names: dict[str, tuple[Optional[str], Optional[str]]], topics: frozenset[str],
) -> dict[str, tuple[str, str]]:
    statements: dict[str, tuple[str, str]] = {}
    placeholders: dict[str, str] = {}

    def anonymize(child: dict) -> str:
        child_id = child["child_id"]
        if child_id not in placeholders:
            key = f"{{child_{len(names) + 1}}}"
            placeholders[child_id] = key
            names[key] = child["child_name_hi"], child["child_name"]
        return placeholders[child_id]

    snapshot = facts.get("ward_snapshot")
    if snapshot is not None:
        if not snapshot["active_children"]:
            statements["empty_ward"] = ("इस तारीख तक कोई सक्रिय बच्चा दर्ज नहीं है।", "No active children are recorded as of this date.")
        elif "queue" in topics:
            red, yellow, green = (snapshot["tier_counts"][tier] for tier in ("RED", "YELLOW", "GREEN"))
            n = snapshot["active_children"]
            statements["ward_counts"] = (
                f"{n} सक्रिय बच्चे हैं: {red} लाल, {yellow} पीले और {green} हरे दर्ज हैं।",
                f"Among {n} active children, recorded tiers are {red} red, {yellow} yellow and {green} green.",
            )
            unknown = snapshot["unassessed_children"]
            if unknown:
                statements["unassessed"] = (f"{unknown} बच्चों का जोखिम स्तर दर्ज नहीं है।", f"{unknown} children have no recorded risk tier.")
        for field, key, label_hi, label_en in (
            ("open_referrals", "referrals", "खुले रेफरल", "open referrals"),
            ("pending_visits", "visits", "बाकी गृह भेंट", "pending home visits"),
            ("meals_recorded", "meals", "दर्ज गर्म भोजन", "recorded hot meals"),
        ):
            if field in snapshot:
                statements[key] = (f"{label_hi}: {snapshot[field]}।", f"There are {snapshot[field]} {label_en}.")
        if "workers_ready" in snapshot:
            ready, total = snapshot["workers_ready"], snapshot["readiness_records"]
            statements["readiness"] = (f"{total} दर्ज कार्यकर्ताओं में से {ready} फ़ील्ड के लिए तैयार हैं।", f"Of {total} workers with a readiness record, {ready} are field-ready.")
        if "queue" in topics and snapshot["active_children"]:
            actions, late = snapshot["open_actions"], snapshot["overdue_actions"]
            statements["actions"] = (f"{actions} काम खुले हैं, इनमें {late} बकाया हैं।", f"There are {actions} open actions, including {late} overdue.")
            for index, row in enumerate(snapshot["top_actions"], start=1):
                child = anonymize(row)
                statements[f"priority_{index}"] = (
                    f"{child} का अगला दर्ज काम: {row['action_title_hi']}।",
                    f"{child}'s next recorded action is {row['action_title_en']}.",
                )

    supply = facts.get("thr_supply")
    if supply is not None:
        collected, stockout, absent = (supply[key] for key in ("collected", "stockout", "family_absent"))
        statements["ration_counts"] = (
            f"पोषाहार: {collected} बार लिया गया, {stockout} बार स्टॉक नहीं था और {absent} बार परिवार अनुपस्थित था।",
            f"Rations: {collected} collected, {stockout} missed due to stockouts and {absent} due to family absence.",
        )
        reported = supply["open_report_count"]
        statements["supply_reports"] = (f"{reported} आपूर्ति रिपोर्ट खुली हैं।", f"There are {reported} open supply reports.")

    health = facts.get("vaccine_illness")
    if health is not None and "vaccines" in topics:
        doses, children = health["overdue_doses"], health["overdue_children_count"]
        statements["overdue_vaccines"] = (f"{children} बच्चों के {doses} टीके बकाया दर्ज हैं।", f"{doses} overdue doses are recorded across {children} children.")
        if health["overdue_children"]:
            children_shown = ", ".join(anonymize(row) for row in health["overdue_children"])
            statements["overdue_names"] = (f"सूची में शामिल बच्चे: {children_shown}।", f"Children on the list include {children_shown}.")
    if health is not None and topics & {"fever", "diarrhoea"}:
        fever, diar = health["recent_fever"], health["recent_diarrhoea"]
        statements["recent_illness"] = (f"हाल के रिकॉर्ड में बुखार के {fever} और दस्त के {diar} मामले हैं।", f"Recent records show {fever} fever entries and {diar} diarrhoea entries.")
        danger, meals = health["danger_sign_flags"], health["hcm_dropoff_flags"]
        statements["recorded_flags"] = (f"{danger} खतरे के संकेत और {meals} भोजन छूटने के संकेत दर्ज हैं।", f"Records show {danger} danger-sign flags and {meals} missed-meal flags.")
    return statements


def _clinical_lines(citations: list[dict], danger_sign: bool) -> list[tuple[str, str]]:
    # Clinical text is copied from the selected citation. A known referral excerpt goes last.
    if not citations:
        return []
    if danger_sign:
        row = citations[0]
        return [(row["referral_hi"], row["referral_en"])]
    row = citations[0]
    hi = row.get("summary_hi") or row["content_hi"]
    en = row.get("summary_en") or row.get("content_en") or hi
    return [(hi, en)]


def _restore_names(text: str, names: dict[str, tuple[Optional[str], Optional[str]]], language: int) -> str:
    unknown = ("बच्चा", "Child")[language]

    def replace(match: re.Match) -> str:
        name_hi, name_en = names[match[0]]
        return (name_hi or name_en if language == 0 else name_en or name_hi) or unknown

    answer = _CHILD_PLACEHOLDER.sub(replace, text)
    replacement = ("संभावित क्लस्टर संकेत", "possible cluster signal")[language]
    return _BANNED.sub(replacement, answer)


def _select_ward_statements(statements: dict, citations: list[dict], topics: frozenset[str], limit: int):
    from app.services.llm_gateway import llm_json

    default = list(statements)[:limit]
    if not default or "empty_ward" in statements:
        return default, None
    schema = {
        "type": "object", "additionalProperties": False, "required": ["evidence_ids"],
        "properties": {"evidence_ids": {"type": "array", "items": {"enum": list(statements)},
                                       "minItems": 1, "maxItems": limit, "uniqueItems": True}},
    }

    def validate(raw: dict) -> dict:
        if not isinstance(raw, dict) or raw.keys() != {"evidence_ids"}:
            raise ValueError("Poochhiye accepts evidence IDs only")
        keys = raw["evidence_ids"]
        if (not isinstance(keys, list) or not 1 <= len(keys) <= limit
                or any(not isinstance(key, str) or key not in statements for key in keys)
                or len(set(keys)) != len(keys) or default[0] not in keys):
            raise ValueError("Poochhiye evidence is outside the allowed selection")
        return {"evidence_ids": keys}

    # Operational statements are constructed server-side from allowed facts. We pass no
    # question, identifiers, notes, or free-form fields. Clinical text is kept on the server.
    safe_evidence = {key: _BANNED.sub("possible cluster signal", lines[1]) for key, lines in statements.items()}
    prompt = (
        "Select the most relevant ward evidence for these topics. Keep the first evidence item. "
        "Return JSON containing only evidence_ids from the list. Never write new claims or advice.\n"
        + json.dumps({"topics": sorted(topics), "ward_facts": safe_evidence,
                      "citations": [row["chunk_id"] for row in citations], "limit": limit}, ensure_ascii=False)
    )
    try:
        result = llm_json("poochhiye_qa", prompt, schema, validate)
        if result is not None:
            return validate(result.out)["evidence_ids"], result.provider
    except Exception as exc:
        log.warning("Poochhiye evidence selection failed (%s)", type(exc).__name__)
    return default, None


def _answer_child_record(db: Session, ward_id: Optional[str], asof: date, name: Optional[str], child_id: Optional[str]) -> dict:
    facts = tool_child_record(db, ward_id, asof, name, child_id)
    record = facts.get("child_record")
    base = {"ward_id": ward_id, "ward_facts": facts, "trace": [{"tool": "child_record", "asof": asof.isoformat()}], "citations": []}
    if record is None:
        if facts["child_matches"]:
            return {**base, "mode": "CLARIFY_CHILD", "grounded": False, "refused": False,
                    "answer_hi": "इस नाम का एक स्पष्ट मिलान नहीं मिला। सही बच्चे का नाम चुनें।",
                    "answer_en": "I couldn’t match that name exactly. Choose the correct child to continue."}
        return {**base, "mode": "REFUSED", "grounded": False, "refused": True,
                "answer_hi": "इस नाम का रिकॉर्ड इस क्षेत्र में नहीं मिला। लाभार्थी सूची में नाम जाँचें।",
                "answer_en": "I couldn’t find that child in the records available to you. Check the beneficiary list for the saved name."}

    name_hi = record["child_name_hi"] or record["child_name"] or "बच्चा"
    name_en = record["child_name"] or record["child_name_hi"] or "Child"
    tiers = {"RED": ("लाल", "red"), "YELLOW": ("पीला", "yellow"), "GREEN": ("हरा", "green")}
    flags = {
        "DANGER_SIGN": ("खतरे का दर्ज संकेत", "recorded danger-sign flag"),
        "FLATLINE": ("वृद्धि ठहराव", "growth stagnation"),
        "SILENT_DROPOFF": ("पोषाहार छूटना", "missed ration pickups"),
        "HCM_DROPOFF": ("केंद्र का भोजन छूटना", "missed centre meals"),
        "MISSED_VACCINE": ("बकाया टीका", "overdue vaccination"),
    }
    hi = f"{name_hi} का रिकॉर्ड मिला।"
    en = f"I found {name_en}'s record."
    if record["tier"]:
        tier_hi, tier_en = tiers[record["tier"]]
        hi += f" दर्ज प्राथमिकता {tier_hi} है।"
        en += f" The recorded priority is {tier_en}."
    else:
        hi += " इस तारीख तक प्राथमिकता दर्ज नहीं है।"
        en += " There is no recorded priority as of this date."
    reasons = [flags[key] for key in record["flags"] if key in flags]
    if reasons:
        hi += " रिकॉर्ड में " + ", ".join(hi for hi, _ in reasons) + " हैं।"
        en += " The record flags: " + ", ".join(en for _, en in reasons) + "."
    action = _load_actions().get(record["action_code"])
    if action:
        hi += f" अगला दर्ज काम: {action['action_title_hi']}।"
        en += f" Next recorded action: {action.get('action_title_en') or 'review the recorded task'}."
    return {**base, "mode": "CHILD_RECORD", "grounded": True, "refused": False,
            "answer_hi": _BANNED.sub("संभावित क्लस्टर संकेत", hi),
            "answer_en": _BANNED.sub("possible cluster signal", en), "provider_used": "deterministic"}


def _answer_weight_count(
    db: Optional[Session], ward_id: Optional[str], asof: date, requested: Optional[WeightCount], suggested_question: Optional[str],
) -> dict:
    base = {"ward_id": ward_id, "ward_facts": {}, "trace": [], "citations": [], "provider_used": "deterministic"}
    if suggested_question:
        hi, en = weight_count_copy(None, confirm_unit=True)
        return {**base, "mode": "CLARIFY_WEIGHT", "grounded": False, "refused": False,
                "answer_hi": hi, "answer_en": en, "suggested_question": suggested_question}
    if requested is None or db is None:
        hi, en = weight_count_copy(None) if requested is None else (POOCHHIYE_REFUSAL_HI, POOCHHIYE_REFUSAL_EN)
        return {**base, "mode": "REFUSED", "grounded": False, "refused": True, "answer_hi": hi, "answer_en": en}
    facts = tool_ward_weight_count(db, ward_id, asof, requested)
    active, measured, matched = (facts[key] for key in ("active_children", "measured_children", "matching_children"))
    if not active:
        hi, en = "इस तारीख तक कोई सक्रिय बच्चा दर्ज नहीं है।", "No active children are recorded as of this date."
    elif not measured:
        hi = f"इस तारीख तक {active} सक्रिय बच्चों में से किसी का वजन दर्ज नहीं है।"
        en = f"None of the {active} active children have a recorded weight as of this date."
    else:
        compare_hi, compare_en = weight_count_copy(requested)
        threshold = f"{requested.threshold_kg:.6f}".rstrip("0").rstrip(".")
        count_hi = "1 बच्चे" if matched == 1 else f"{matched} बच्चों"
        count_en = "1 child weighs" if matched == 1 else f"{matched} children weigh"
        hi = f"नवीनतम दर्ज वजन के अनुसार, {count_hi} का वजन {threshold} किलो {compare_hi} है। {active} सक्रिय बच्चों में से {measured} का वजन दर्ज है।"
        en = f"Using the latest recorded weights, {count_en} {compare_en} {threshold} kg. Weight is recorded for {measured} of {active} active children."
    return {**base, "mode": "WARD_FACTS", "grounded": True, "refused": False, "answer_hi": hi, "answer_en": en,
            "ward_facts": {"weight_count": facts}, "trace": [{"tool": "weight_count", "asof": asof.isoformat()}]}


def answer_poochhiye(
    question: str,
    age_band: Optional[str] = None,
    similarity_gate: Optional[float] = None,
    max_snippets: Optional[int] = None,
    *,
    db: Optional[Session] = None,
    ward_id: Optional[str] = None,
    asof: Optional[date] = None,
    child_id: Optional[str] = None,
) -> dict[str, Any]:
    """Plan read-only retrieval using rules and render a short evidence-based answer."""
    try:
        return _answer_poochhiye(question, age_band, similarity_gate, max_snippets, db, ward_id, asof, child_id)
    except Exception as exc:
        log.error("Poochhiye could not assemble a grounded answer (%s)", type(exc).__name__)
        return _refusal(ward_id, degraded=True)


def _answer_poochhiye(question, age_band, similarity_gate, max_snippets, db, ward_id, asof, child_id):
    intent = detect_poochhiye_intent(question)
    asof = asof or datetime.now(IST).date()
    name = requested_child_name(question)
    if db is not None and child_id:
        return _answer_child_record(db, ward_id, asof, name, child_id)
    if "weight_count" in intent.operational:
        return _answer_weight_count(db, ward_id, asof, intent.weight_count, intent.suggested_weight_question)
    if db is not None and name:
        return _answer_child_record(db, ward_id, asof, name, None)
    try:
        cfg = load_thresholds().poochhiye
    except Exception as exc:
        log.error("Poochhiye threshold config is unavailable (%s). Using defaults.", type(exc).__name__)
        cfg = PoochhiyeThresholds()

    degraded = False

    def attempt(tool, *args, **kwargs):
        nonlocal degraded
        try:
            return tool(*args, **kwargs)
        except Exception as exc:
            degraded = True
            log.warning("Poochhiye %s unavailable (%s)", tool.__name__, type(exc).__name__)
            return None

    citations = []
    if intent.clinical:
        chunks = attempt(guideline_kb_chunk_count)
        if chunks:
            citations = attempt(
                tool_search_kb, question, age_band, cfg.similarity_gate if similarity_gate is None else similarity_gate,
                intent=intent, max_snippets=cfg.max_snippets if max_snippets is None else max_snippets,
            ) or []
        else:
            degraded = True
    facts: dict[str, Any] = {}
    if db is not None and intent.operational:
        if intent.operational & _QUEUE_TOPICS:
            snapshot = attempt(tool_ward_queue_snapshot, db, ward_id, asof, set(intent.operational))
            if snapshot is not None:
                catalogue = attempt(_load_actions) or {}
                for action in snapshot["top_actions"]:
                    entry = catalogue.get(action["action_code"], {})
                    action["action_title_hi"] = entry.get("action_title_hi") or "दर्ज काम देखें"
                    action["action_title_en"] = entry.get("action_title_en") or "review the recorded task"
                facts["ward_snapshot"] = snapshot
        if "thr" in intent.operational:
            supply = attempt(tool_ward_thr_supply, db, ward_id, asof)
            if supply is not None:
                facts["thr_supply"] = supply
        if intent.operational & _HEALTH_RECORD_TOPICS:
            health = attempt(tool_ward_vaccines_illness, db, ward_id, asof)
            if health is not None:
                facts["vaccine_illness"] = health

    trace = [{"tool": tool, "asof": asof.isoformat()} for tool in facts]
    if citations:
        trace.append({"tool": "guideline_kb", "matches": len(citations)})
    common = {
        "ward_id": ward_id, "ward_facts": facts, "trace": trace,
        "citations": citations, "similarity_score": citations[0]["score"] if citations else 0.0,
        "degraded": degraded,
    }
    if not facts and not citations:
        return _refusal(ward_id, degraded=degraded)

    names: dict[str, tuple[Optional[str], Optional[str]]] = {}
    statements = _ward_statements(facts, names, intent.operational)
    clinical = _clinical_lines(citations, intent.danger_sign)
    if intent.danger_sign and not clinical:
        clinical = [("इस सवाल के लिए गाइडबुक में रेफरल का निर्देश नहीं मिला।",
                     "The guidebook has no matching referral step for this question.")]
    clinical_sentences = max(
        (len(re.split(r"(?<=[।.!?])\s+", line.strip())) for pair in clinical for line in pair), default=0,
    )
    limit = min(3, max(1, 4 - clinical_sentences))
    selections, provider = _select_ward_statements(statements, citations, intent.operational, limit)
    lines = [statements[key] for key in selections] + clinical
    mode = "WARD_KB" if facts and citations else "WARD_FACTS" if facts else "DETERMINISTIC_KB"
    return {
        **common, "refused": False, "grounded": True, "mode": mode,
        "answer_hi": _restore_names(" ".join(line[0] for line in lines), names, 0),
        "answer_en": _restore_names(" ".join(line[1] for line in lines), names, 1),
        "provider_used": provider or "deterministic",
    }
