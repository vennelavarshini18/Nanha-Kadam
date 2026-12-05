"""Structured Hindi voice measurement extraction (Claude API + deterministic fallback)."""

from __future__ import annotations

from typing import Optional

import json
import os
import re
import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.hero import VoiceLog
from app.schemas.voice import VoiceMeasurementExtraction

_DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")

_SYMPTOM_PATTERNS: list[tuple[str, str]] = [
    (r"(दस्त|पेचिश|लूज\s*मोशन|diarrhoea|loose\s*motion)", "DIARRHOEA"),
    (r"(बुखार|ताप|fever)", "FEVER"),
    (r"(खांसी|खाँसी|जुकाम|cough)", "COUGH"),
    (r"(उल्टी|वमन|vomit)", "VOMITING"),
    (r"(सुस्ती|सुस्त|कमजोरी|थकान|letharg)", "LETHARGY"),
]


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

    oedema: Optional[bool] = None
    if re.search(r"(सूजन\s*नहीं|no\s*oedema|बिना\s*सूजन)", lower):
        oedema = False
    elif re.search(r"(सूजन|पैर\s*फूल|oedema|edema)", lower):
        oedema = True

    symptoms: list[str] = []
    for pattern, code in _SYMPTOM_PATTERNS:
        if re.search(pattern, lower) and code not in symptoms:
            symptoms.append(code)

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

    return VoiceMeasurementExtraction(
        child_ref=child_ref,
        weight_kg=weight_kg,
        len_ht_cm=len_ht_cm,
        muac_cm=muac_cm,
        oedema=oedema,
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
