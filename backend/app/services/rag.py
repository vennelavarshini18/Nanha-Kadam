"""Grounded RAG service over /content/guideline_kb.json and /content/action_library.json."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

PROJECT_ROOT = Path(__file__).resolve().parents[3]
KB_PATH = PROJECT_ROOT / "content" / "guideline_kb.json"
ACTION_LIB_PATH = PROJECT_ROOT / "content" / "action_library.json"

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


@lru_cache(maxsize=1)
def _load_kb() -> list[dict[str, Any]]:
    if not KB_PATH.exists():
        return []
    return json.loads(KB_PATH.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def _load_actions() -> dict[str, dict[str, Any]]:
    if not ACTION_LIB_PATH.exists():
        return {}
    rows = json.loads(ACTION_LIB_PATH.read_text(encoding="utf-8"))
    return {str(r["action_code"]): r for r in rows if "action_code" in r}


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
