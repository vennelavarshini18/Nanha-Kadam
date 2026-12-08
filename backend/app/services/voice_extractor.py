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

# Only bounded measurement-number phrases may leave the first-party API.
_HINDI_NUMBER_WORDS = """
शून्य एक दो तीन चार पांच पाँच छह छः सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह पन्द्रह सोलह
सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस
इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस
चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन
सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर
इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी इक्यासी बयासी तिरासी
चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पंचानवे
छियानवे सत्तानवे अट्ठानवे निन्यानवे सौ सवा साढ़े साढ़े पौने डेढ़ ढाई आधा दशमलव पॉइंट प्वाइंट
""".split()
_NUMBER_TOKEN = "(?:" + "|".join(_HINDI_NUMBER_WORDS) + r"|\d{1,3}(?:\.\d{1,2})?)"
_MEASUREMENT_LABELS = {
    "weight_kg": (r"वज़न|वजन|weight|vajan", r"किलो|किग्रा|kg|kilo"),
    "len_ht_cm": (r"लंबाई|लम्बाई|ऊंचाई|ऊँचाई|कद|length|height", r"सेमी|सेंटीमीटर|cm"),
    "muac_cm": (r"muac|एमयूएसी|म्यूक|बांह|बाँह", r"सेमी|सेंटीमीटर|cm"),
}
_MEASUREMENT_SNIPPETS = {
    field: re.compile(
        rf"(?<!{_FINDING_BOUNDARY})(?:{label})(?:\s+की\s+नाप)?\s*[:=\-]?\s*"
        rf"({_NUMBER_TOKEN}(?:\s+{_NUMBER_TOKEN}){{0,4}})\s*(?:{unit})(?!{_FINDING_BOUNDARY})",
        re.IGNORECASE,
    )
    for field, (label, unit) in _MEASUREMENT_LABELS.items()
}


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
    """Parse the transcript in memory and optionally convert allowlisted number phrases."""
    api_key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    local = deterministic_hindi_extract(transcript_hi)
    extraction = local.model_copy(update={"child_ref": "", "notes_hi": ""})
    snippets = {}
    if api_key:
        normalized = _normalize_digits(transcript_hi).replace("।", " ").replace("॥", " ")
        for field, pattern in _MEASUREMENT_SNIPPETS.items():
            if getattr(extraction, field) is None and (match := pattern.search(normalized)):
                snippets[field] = " ".join(match.group(1).split())

    if snippets:
        try:
            import anthropic

            client = anthropic.Anthropic(api_key=api_key)
            prompt = (
                "Convert each supplied Hindi number phrase to a decimal number. "
                "Return only a JSON object with the same keys and a number or null for each value.\n"
                f"{json.dumps(snippets, ensure_ascii=False)}"
            )
            msg = client.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=100,
                messages=[{"role": "user", "content": prompt}],
            )
            raw_text = msg.content[0].text.strip()
            data = json.loads(raw_text)
            numbers = VoiceMeasurementExtraction.model_validate({
                "child_ref": "", **{field: data.get(field) for field in snippets},
            })
            for field in snippets:
                if (value := getattr(numbers, field)) is not None:
                    setattr(extraction, field, value)
            extraction.unclear_fields = [field for field in extraction.unclear_fields if getattr(extraction, field) is None]
        except Exception:
            pass

    # Keep the structured audit fields without retaining the utterance or child reference.
    db.add(
        VoiceLog(
            utt_id=f"utt_{uuid.uuid4().hex[:12]}",
            user_id=user_id,
            ts=datetime.now(timezone.utc),
            transcript_hi="",
            asr_conf=asr_conf,
            extracted_json=extraction.model_dump(),
            confirmed=False,
            corrected_fields=None,
        )
    )
    db.commit()
    return extraction
