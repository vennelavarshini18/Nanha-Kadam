"""Language and topic rules for Poochhiye requests."""

from dataclasses import dataclass
import json
from pathlib import Path
import re
import unicodedata
from typing import Optional

_RULES = json.loads((Path(__file__).resolve().parents[3] / "config" / "poochhiye_intents.json").read_text(encoding="utf-8"))
_TOPIC_WORDS = _RULES["topicWords"]
_OP_TOPICS = {"queue", "thr", "vaccines", "diarrhoea", "fever", "referrals", "visits", "readiness", "meals"}
_CLINICAL_TOPICS = set(_TOPIC_WORDS) - {"queue", "readiness", "visits", "fever"}
_AGE_WORDS = {word: age for age, words in enumerate(_RULES["monthWords"]) for word in words}
_AGE_TOKEN = "|".join(_AGE_WORDS)
_WEIGHT = _RULES["weightCount"]
_WEIGHT_OPERATORS = {word: op for op, words in _WEIGHT["comparisons"].items() for word in words}
_WEIGHT_UNITS = {word: unit for unit, words in _WEIGHT["units"].items() for word in words}
_WEIGHT_UNIT_TOKEN = "|".join(_WEIGHT_UNITS)
_WEIGHT_NUMBER = rf"[0-9]{{1,6}}(?:\.[0-9]{{1,3}})?|{_AGE_TOKEN}"
_WEIGHT_UNIT_IN_QUESTION = re.compile(rf"(?:[0-9]|^| )(?:{_WEIGHT_UNIT_TOKEN})(?: |$)")
_UNCLEAR_WEIGHT_UNIT = re.compile(rf"(?<!\S)({_WEIGHT_NUMBER})(?: ?(?:{'|'.join(_WEIGHT['partialKgUnits'])}))?(?!\S)")
_WEIGHT_PATTERNS = [
    re.compile(pattern.format(
        scopeEn=_WEIGHT["scopeEn"], scopeHi=_WEIGHT["scopeHi"], scopeHinglish=_WEIGHT["scopeHinglish"],
        comparison=f"(?P<comparison>{'|'.join(_WEIGHT_OPERATORS)})",
        amount=rf"(?P<number>{_WEIGHT_NUMBER}) ?(?P<unit>{_WEIGHT_UNIT_TOKEN})",
    ))
    for pattern in _WEIGHT["patterns"]
]
_ROSTER_QUERIES = re.compile("|".join(f"(?:{pattern})" for pattern in _RULES["rosterQueries"]))
_UNSUPPORTED_WEIGHT_NUMBER = re.compile(r"[-−<>=≤≥]\s*\d|(?<!\d)\.\d")


@dataclass(frozen=True)
class WeightCount:
    comparison: str
    threshold_kg: float


@dataclass(frozen=True)
class PoochhiyeIntent:
    operational: frozenset[str]
    clinical: frozenset[str]
    danger_sign: bool
    weight_count: Optional[WeightCount] = None
    suggested_weight_question: Optional[str] = None


def normalize_question(question: str) -> str:
    text = unicodedata.normalize("NFKC", question).casefold()
    text = "".join(str(unicodedata.decimal(ch)) if ch.isdecimal() else ch for ch in text)
    # Keep decimal points inside numbers while treating sentence punctuation as a boundary.
    return " ".join(re.sub(r"[^\w\u0900-\u097F.]+|(?<!\d)\.|\.(?!\d)", " ", text).split())


def _has_phrase(text: str, words: list[str]) -> bool:
    padded = f" {text} "
    return any(f" {word} " in padded for word in words)


def _requested_weight_count(question: str, normalized: str) -> Optional[WeightCount]:
    if _UNSUPPORTED_WEIGHT_NUMBER.search(unicodedata.normalize("NFKC", question)):
        return None
    for pattern in _WEIGHT_PATTERNS:
        match = pattern.fullmatch(normalized)
        if match:
            number, unit, comparison = match["number"], match["unit"], match["comparison"]
            amount = _AGE_WORDS[number] if number in _AGE_WORDS else float(number)
            if amount > 0:
                return WeightCount(_WEIGHT_OPERATORS[comparison], amount / (1000 if _WEIGHT_UNITS[unit] == "g" else 1))
    return None


def weight_count_copy(weight_count: Optional[WeightCount], *, confirm_unit: bool = False) -> tuple[str, str]:
    if confirm_unit:
        return tuple(_WEIGHT["unitConfirmation"])
    if weight_count is None:
        return tuple(_WEIGHT["clarification"])
    return tuple(_WEIGHT["labels"][weight_count.comparison])


def detect_poochhiye_intent(question: str) -> PoochhiyeIntent:
    text = normalize_question(question)
    count = _has_phrase(text, _RULES["countWords"])
    weight_count = _requested_weight_count(question, text) if count else None
    weight_subject = count and _has_phrase(text, _WEIGHT["subjects"])
    if count and (weight_count or weight_subject or _WEIGHT_UNIT_IN_QUESTION.search(text)):
        suggestion = None
        if weight_subject and weight_count is None:
            unit = "किलो" if re.search(r"[\u0900-\u097f]", text) else "kg"
            candidate = _UNCLEAR_WEIGHT_UNIT.sub(rf"\1 {unit}", text, count=1)
            if candidate != text and _requested_weight_count(question, candidate):
                suggestion = candidate
        return PoochhiyeIntent(frozenset({"weight_count"}), frozenset(), False, weight_count, suggestion)
    topics = {topic for topic, words in _TOPIC_WORDS.items() if _has_phrase(text, words)}
    ward = _has_phrase(text, _RULES["wardWords"])
    status = _has_phrase(text, _RULES["statusWords"])
    children = _has_phrase(text, _RULES["childWords"])
    guidance = _has_phrase(text, _RULES["guidanceWords"])
    danger_sign = _has_phrase(text, _RULES["dangerWords"])
    operational = set()
    queue = _has_phrase(text, _RULES["queueWords"])
    if not (ward or children or queue):
        topics.discard("queue")
    if ward or status or topics & {"queue", "readiness", "visits"}:
        operational.update(topics & _OP_TOPICS)
        if not operational and _ROSTER_QUERIES.fullmatch(text):
            operational.add("queue")
    if danger_sign and ward:
        operational.add("fever")
    unsupported_count = count and (ward or children) and not operational and not guidance and not danger_sign
    clinical = topics & _CLINICAL_TOPICS if not unsupported_count and (not operational or guidance or danger_sign) else set()
    return PoochhiyeIntent(frozenset(operational), frozenset(clinical), danger_sign)


_AGE = re.compile(
    rf"(?<!\S)([0-9]{{1,3}}|{_AGE_TOKEN}) (month|months|mahina|mahine|mahino|माह|महीना|महीने|महीनों|मंथ|मंथ्स)(?!\S)"
)


def requested_age_months(question: str) -> Optional[int]:
    text = normalize_question(question)
    match = _AGE.search(text)
    if not match:
        return None
    token = match.group(1)
    months = int(token) if token.isdecimal() else _AGE_WORDS[token]
    before, after = text[:match.start()].rstrip(), text[match.end():].lstrip()
    if before.endswith(("under", "less than", "younger than", "below")) or after.startswith(("से कम", "से छोटे", "se kam", "se chhote")):
        return max(0, months - 1)
    return months


def requested_child_name(question: str) -> Optional[str]:
    text = normalize_question(question)
    for prefix in _RULES["childPrefixes"]:
        if text.startswith(prefix + " "):
            name = text[len(prefix) + 1:]
            return name.removesuffix(" have") if prefix == "what problem does" else name
    for suffix in _RULES["childSuffixes"]:
        if text.endswith(" " + suffix):
            return text[:-(len(suffix) + 1)]
    return None


def spoken_name_key(name: str) -> str:
    # Relax common transcription differences for suggestions only.
    key = re.sub(r"(^| )ब", r"\1व", normalize_question(name))
    return re.sub(r"(^| )b(?=[a-z])", r"\1v", key).replace("aa", "a")


def guideline_topics() -> dict[str, list[str]]:
    return _RULES["guidelineChunks"]
