"""Structured Hindi voice measurement extraction (Claude API + deterministic fallback)."""

from __future__ import annotations

from typing import Optional

import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from app.models.hero import VoiceLog
from app.schemas.voice import VoiceMeasurementExtraction

_DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

_FINDINGS_CONFIG = Path(__file__).resolve().parents[3] / "content" / "voice_findings.json"
_FINDINGS = json.loads(_FINDINGS_CONFIG.read_text(encoding="utf-8"))
_FINDING_WORDS = {
    code: re.compile(pattern, re.IGNORECASE) for code, pattern in _FINDINGS["findings"].items()
}
_FINDING_BOUNDARY = f"[{_FINDINGS['word_characters']}]"
_FINDING_ALTERNATIVES = "|".join(_FINDINGS["findings"].values())
_FINDING_WORD = rf"(?<!{_FINDING_BOUNDARY})(?:{_FINDING_ALTERNATIVES})(?!{_FINDING_BOUNDARY})"
_FINDING_TOKEN = re.compile(_FINDING_WORD, re.IGNORECASE)
_FINDING_GROUP = re.compile(
    rf"(?<!{_FINDING_BOUNDARY})({_FINDINGS['negative_prefix']})?"
    rf"({_FINDING_WORD}(?:{_FINDINGS['conjunction']}{_FINDING_WORD})*)"
    rf"({_FINDINGS['negative_suffix']}(?!{_FINDING_BOUNDARY}))?",
    re.IGNORECASE,
)


def _extract_findings(text: str) -> tuple[set[str], set[str]]:
    present: set[str] = set()
    absent: set[str] = set()
    for prefix, group, suffix in _FINDING_GROUP.findall(text):
        observations = absent if prefix or suffix else present
        for word in _FINDING_TOKEN.findall(group):
            code = next(code for code, pattern in _FINDING_WORDS.items() if pattern.fullmatch(word))
            observations.add(code)
    return present, absent


def _oedema_value(present: set[str], absent: set[str]) -> Optional[bool]:
    seen_positive = "OEDEMA" in present
    seen_negative = "OEDEMA" in absent
    return None if seen_positive == seen_negative else seen_positive


def _normalize_digits(text: str) -> str:
    return text.translate(_DEVANAGARI_DIGITS)


def deterministic_hindi_extract(transcript_hi: str) -> VoiceMeasurementExtraction:
    """Deterministic Hindi Devanagari / Hinglish parser matching voice_extraction.schema.json."""
    norm = _normalize_digits(transcript_hi.strip())
    lower = norm.lower()

    weight_kg: Optional[float] = None
    m_wt = re.search(
        r"(?:वजन|weight)?\s*(\d+(?:\.\d+)?)\s*(?:किलो|किग्रा|kg|kilo)",
        lower,
    )
    if m_wt:
        val = round(float(m_wt.group(1)), 1)
        if 1.0 <= val <= 35.0:
            weight_kg = val

    len_ht_cm: Optional[float] = None
    m_ht = re.search(
        r"(?:लंबाई|ऊंचाई|ऊँचाई|कद|length|height)?\s*(\d+(?:\.\d+)?)\s*(?:सेमी|सेंटीमीटर|cm)",
        lower,
    )
    if m_ht:
        val = round(float(m_ht.group(1)), 1)
        if 40.0 <= val <= 130.0:
            len_ht_cm = val

    muac_cm: Optional[float] = None
    m_muac = re.search(
        r"(?:muac|म्यूक|बांह|बाँह)\s*(?:की\s*नाप)?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(?:सेमी|cm)?",
        lower,
    )
    if m_muac:
        val = round(float(m_muac.group(1)), 1)
        if 7.0 <= val <= 25.0:
            muac_cm = val

    present, absent = _extract_findings(lower)
    symptoms = [code for code in _FINDING_WORDS if code != "OEDEMA" and code in present and code not in absent]

    # Extract child reference (first word or token before "का/की/के")
    child_ref = "अज्ञात बच्चा"
    m_child = re.match(r"^([^\d,।.]+?)\s+(?:का|की|के)\b", norm)
    if m_child:
        child_ref = m_child.group(1).strip()
    elif norm:
        child_ref = norm.split()[0]

    unclear: list[str] = []
    if weight_kg is None:
        unclear.append("weight_kg")
    if len_ht_cm is None:
        unclear.append("len_ht_cm")
    if "OEDEMA" in present and "OEDEMA" in absent:
        unclear.append("oedema")

    return VoiceMeasurementExtraction(
        child_ref=child_ref,
        weight_kg=weight_kg,
        len_ht_cm=len_ht_cm,
        muac_cm=muac_cm,
        oedema=_oedema_value(present, absent),
        symptoms=symptoms,
        notes_hi=transcript_hi.strip(),
        unclear_fields=unclear,
    )


def extract_voice_measurement(
    db: Session,
    user_id: str,
    transcript_hi: str,
    asr_conf: float = 1.0,
) -> VoiceMeasurementExtraction:
    """Extract structured measurement JSON (Claude when provisioned, deterministic fallback otherwise)."""
    api_key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    extraction: Optional[VoiceMeasurementExtraction] = None

    if api_key:
        try:
            import anthropic

            client = anthropic.Anthropic(api_key=api_key)
            prompt = (
                "Extract child measurement fields from this Hindi AWW voice transcript as strict JSON with keys: "
                "child_ref (string), weight_kg (float|null 1-35), len_ht_cm (float|null 40-130), "
                "muac_cm (float|null 7-25), oedema (bool|null), "
                "symptoms (list of FEVER|DIARRHOEA|COUGH|VOMITING|LETHARGY), notes_hi (string), unclear_fields (list[str]).\n"
                "Include only affirmed symptoms. Return oedema=false when swelling is explicitly denied, "
                "and null when it is unmentioned or unclear.\n"
                f"Transcript: {transcript_hi}"
            )
            msg = client.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=300,
                messages=[{"role": "user", "content": prompt}],
            )
            raw_text = msg.content[0].text.strip()
            data = json.loads(raw_text)
            extraction = VoiceMeasurementExtraction.model_validate(data)
        except Exception:
            extraction = None

    if extraction is None:
        extraction = deterministic_hindi_extract(transcript_hi)
    else:
        # A model response must not turn a recognized denial into a positive finding.
        present, absent = _extract_findings(transcript_hi)
        extraction.symptoms = [symptom for symptom in extraction.symptoms if symptom not in absent]
        if "OEDEMA" in absent:
            extraction.oedema = _oedema_value(present, absent)
            if extraction.oedema is None and "oedema" not in extraction.unclear_fields:
                extraction.unclear_fields.append("oedema")

    # Log utterance
    db.add(
        VoiceLog(
            utt_id=f"utt_{uuid.uuid4().hex[:12]}",
            user_id=user_id,
            ts=datetime.now(timezone.utc),
            transcript_hi=transcript_hi,
            asr_conf=asr_conf,
            extracted_json=extraction.model_dump(),
            confirmed=False,
            corrected_fields=None,
        )
    )
    db.commit()
    return extraction
