"""Triage logic and seed data for Lactating Mothers (0-6 Months Postpartum)."""

from __future__ import annotations

from copy import deepcopy
from typing import Any, Optional


SEED_LACTATING_MOTHERS: list[dict[str, Any]] = [
    {
        "id": "lm-001",
        "name": "Meera Devi",
        "name_hi": "मीरा देवी",
        "delivery_date": "2026-11-29",
        "postpartum_days": 9,
        "delivery_type": "Normal",
        "delivery_place": "Home",
        "linked_child_id": None,
        "linked_child_name": "Baby Aarav",
        "linked_child_age_months": 0,
        "hb_g_dl": 8.4,
        "weight_kg": 47.0,
        "maternal_muac_cm": 22.4,
        "bp_systolic": 116,
        "bp_diastolic": 74,
        "pnc_visits": {
            "day1": {"completed": True, "date": "2026-11-30", "overdue": False},
            "day3": {"completed": True, "date": "2026-12-02", "overdue": False},
            "day7": {"completed": False, "date": None, "overdue": True},
            "day14": {"completed": False, "date": None, "overdue": False},
            "day21": {"completed": False, "date": None, "overdue": False},
            "day28": {"completed": False, "date": None, "overdue": False},
            "day42": {"completed": False, "date": None, "overdue": False},
        },
        "early_initiation_1hr": "No",
        "ebf_status": "Active",
        "lactation_issues": ["latching_difficulty"],
        "postpartum_ifa_adherent": True,
        "postpartum_calcium_adherent": False,
        "thr_status": "Pending",
        "extra_meal_hydration_counselled": True,
        "danger_signs": {
            "heavy_bleeding_or_foul_discharge": True,
            "high_fever": True,
            "mastitis_breast_swelling": False,
            "severe_dizziness_or_breathlessness": False,
            "persistent_sadness_or_distress": False,
        },
    },
    {
        "id": "lm-002",
        "name": "Pooja Sharma",
        "name_hi": "पूजा शर्मा",
        "delivery_date": "2026-10-08",
        "postpartum_days": 61,
        "delivery_type": "C-Section",
        "delivery_place": "Hospital",
        "linked_child_id": None,
        "linked_child_name": "Diya Sharma",
        "linked_child_age_months": 2,
        "hb_g_dl": 9.2,
        "weight_kg": 51.5,
        "maternal_muac_cm": 23.8,
        "bp_systolic": 118,
        "bp_diastolic": 78,
        "pnc_visits": {
            "day1": {"completed": True, "date": "2026-10-09", "overdue": False},
            "day3": {"completed": True, "date": "2026-10-11", "overdue": False},
            "day7": {"completed": True, "date": "2026-10-15", "overdue": False},
            "day14": {"completed": True, "date": "2026-10-22", "overdue": False},
            "day21": {"completed": True, "date": "2026-10-29", "overdue": False},
            "day28": {"completed": True, "date": "2026-11-05", "overdue": False},
            "day42": {"completed": False, "date": None, "overdue": True},
        },
        "early_initiation_1hr": "Yes",
        "ebf_status": "Mixed feeding",
        "lactation_issues": ["low_milk_supply_perception"],
        "postpartum_ifa_adherent": True,
        "postpartum_calcium_adherent": True,
        "thr_status": "Received",
        "extra_meal_hydration_counselled": True,
        "danger_signs": {
            "heavy_bleeding_or_foul_discharge": False,
            "high_fever": False,
            "mastitis_breast_swelling": False,
            "severe_dizziness_or_breathlessness": False,
            "persistent_sadness_or_distress": False,
        },
    },
    {
        "id": "lm-003",
        "name": "Savita Kumari",
        "name_hi": "सविता कुमारी",
        "delivery_date": "2026-11-20",
        "postpartum_days": 18,
        "delivery_type": "Normal",
        "delivery_place": "Hospital",
        "linked_child_id": None,
        "linked_child_name": "Rohan Kumar",
        "linked_child_age_months": 1,
        "hb_g_dl": 6.6,
        "weight_kg": 45.2,
        "maternal_muac_cm": 21.9,
        "bp_systolic": 144,
        "bp_diastolic": 92,
        "pnc_visits": {
            "day1": {"completed": True, "date": "2026-11-21", "overdue": False},
            "day3": {"completed": True, "date": "2026-11-23", "overdue": False},
            "day7": {"completed": True, "date": "2026-11-27", "overdue": False},
            "day14": {"completed": False, "date": None, "overdue": True},
            "day21": {"completed": False, "date": None, "overdue": False},
            "day28": {"completed": False, "date": None, "overdue": False},
            "day42": {"completed": False, "date": None, "overdue": False},
        },
        "early_initiation_1hr": "Yes",
        "ebf_status": "Active",
        "lactation_issues": [],
        "postpartum_ifa_adherent": False,
        "postpartum_calcium_adherent": False,
        "thr_status": "Pending",
        "extra_meal_hydration_counselled": False,
        "danger_signs": {
            "heavy_bleeding_or_foul_discharge": False,
            "high_fever": False,
            "mastitis_breast_swelling": False,
            "severe_dizziness_or_breathlessness": True,
            "persistent_sadness_or_distress": False,
        },
    },
    {
        "id": "lm-004",
        "name": "Rekha Yadav",
        "name_hi": "रेखा यादव",
        "delivery_date": "2026-08-10",
        "postpartum_days": 120,
        "delivery_type": "Normal",
        "delivery_place": "Hospital",
        "linked_child_id": None,
        "linked_child_name": "Kavya Yadav",
        "linked_child_age_months": 4,
        "hb_g_dl": 11.6,
        "weight_kg": 53.0,
        "maternal_muac_cm": 24.5,
        "bp_systolic": 114,
        "bp_diastolic": 74,
        "pnc_visits": {
            "day1": {"completed": True, "date": "2026-08-11", "overdue": False},
            "day3": {"completed": True, "date": "2026-08-13", "overdue": False},
            "day7": {"completed": True, "date": "2026-08-17", "overdue": False},
            "day14": {"completed": True, "date": "2026-08-24", "overdue": False},
            "day21": {"completed": True, "date": "2026-08-31", "overdue": False},
            "day28": {"completed": True, "date": "2026-09-07", "overdue": False},
            "day42": {"completed": True, "date": "2026-09-21", "overdue": False},
        },
        "early_initiation_1hr": "Yes",
        "ebf_status": "Active",
        "lactation_issues": [],
        "postpartum_ifa_adherent": True,
        "postpartum_calcium_adherent": True,
        "thr_status": "Received",
        "extra_meal_hydration_counselled": True,
        "danger_signs": {
            "heavy_bleeding_or_foul_discharge": False,
            "high_fever": False,
            "mastitis_breast_swelling": False,
            "severe_dizziness_or_breathlessness": False,
            "persistent_sadness_or_distress": False,
        },
    },
]

_MEMORY_STORE: dict[str, dict[str, Any]] = {
    row["id"]: deepcopy(row) for row in SEED_LACTATING_MOTHERS
}


def format_postpartum_age(days: int) -> str:
    if days < 42:
        return f"Day {days} postpartum"
    months = max(1, round(days / 30))
    return f"{months} mo postpartum"


def compute_lactating_triage(record: dict[str, Any]) -> dict[str, Any]:
    days = int(record.get("postpartum_days", 0))
    age_label = format_postpartum_age(days)
    danger_signs = record.get("danger_signs") or {}
    has_danger_sign = any(bool(v) for v in danger_signs.values())
    hb = float(record.get("hb_g_dl", 11.0))
    muac = float(record.get("maternal_muac_cm", 23.0))
    bp_sys = int(record.get("bp_systolic", 120))
    bp_dia = int(record.get("bp_diastolic", 80))
    high_bp_6wks = days <= 42 and (bp_sys >= 140 or bp_dia >= 90)
    ebf_status = record.get("ebf_status", "Active")
    lactation_issues = record.get("lactation_issues") or []
    pnc_visits = record.get("pnc_visits") or {}
    overdue_pnc = [
        k for k, v in pnc_visits.items()
        if isinstance(v, dict) and v.get("overdue") and not v.get("completed")
    ]
    missed_supplements = (
        not bool(record.get("postpartum_ifa_adherent", True))
        or not bool(record.get("postpartum_calcium_adherent", True))
        or record.get("thr_status") in ("Pending", "Stockout")
    )

    if has_danger_sign or hb < 7.0 or high_bp_6wks or ebf_status == "Stopped":
        status = "Urgent"
        tier = "RED"
        if danger_signs.get("high_fever") and danger_signs.get("heavy_bleeding_or_foul_discharge"):
            preview_en = f"{age_label} · High fever & heavy bleeding — Urgent PNC referral."
            preview_hi = f"{age_label} · तेज़ बुखार व अधिक रक्तस्राव — तुरंत PNC रेफरल।"
        elif has_danger_sign:
            preview_en = f"{age_label} · Postpartum danger sign — Urgent PNC referral."
            preview_hi = f"{age_label} · प्रसवोत्तर खतरे का संकेत — तुरंत PNC रेफरल।"
        elif hb < 7.0:
            preview_en = f"{age_label} · Hb {hb:.1f} g/dL — Severe postpartum anemia."
            preview_hi = f"{age_label} · Hb {hb:.1f} g/dL — गंभीर प्रसवोत्तर एनीमिया।"
        elif high_bp_6wks:
            preview_en = f"{age_label} · BP {bp_sys}/{bp_dia} mmHg — Urgent postpartum BP check."
            preview_hi = f"{age_label} · BP {bp_sys}/{bp_dia} — उच्च रक्तचाप रेफरल।"
        else:
            preview_en = f"{age_label} · Breastfeeding stopped — Urgent feeding support."
            preview_hi = f"{age_label} · स्तनपान बंद — तुरंत सहायता आवश्यक।"
    elif (7.0 <= hb < 11.0) or len(overdue_pnc) > 0 or len(lactation_issues) > 0 or ebf_status == "Mixed feeding" or muac < 23.0 or missed_supplements:
        status = "Watch"
        tier = "YELLOW"
        notes_en: list[str] = []
        notes_hi: list[str] = []
        if 7.0 <= hb < 11.0:
            notes_en.append(f"Hb {hb:.1f} g/dL")
            notes_hi.append(f"Hb {hb:.1f} g/dL")
        if len(lactation_issues) > 0 or ebf_status == "Mixed feeding":
            notes_en.append("Breastfeeding difficulty reported")
            notes_hi.append("स्तनपान में कठिनाई")
        if muac < 23.0:
            notes_en.append(f"MUAC {muac:.1f} cm")
            notes_hi.append(f"MUAC {muac:.1f} cm")
        if overdue_pnc:
            notes_en.append("PNC visit overdue")
            notes_hi.append("PNC विज़िट बकाया")
        if missed_supplements:
            notes_en.append("IFA/THR pending")
            notes_hi.append("IFA/THR बकाया")
        preview_en = f"{age_label} · {' · '.join(notes_en[:2])}."
        preview_hi = f"{age_label} · {' · '.join(notes_hi[:2])}।"
    else:
        status = "Healthy"
        tier = "GREEN"
        preview_en = f"{age_label} · Exclusive breastfeeding · THR received."
        preview_hi = f"{age_label} · केवल स्तनपान · THR प्राप्त।"

    return {
        "postpartum_age_label": age_label,
        "triage_status": status,
        "tier": tier,
        "preview_en": preview_en,
        "preview_hi": preview_hi,
    }


def enrich_lactating_mother(record: dict[str, Any]) -> dict[str, Any]:
    out = deepcopy(record)
    out.update(compute_lactating_triage(out))
    return out


def list_lactating_mothers() -> list[dict[str, Any]]:
    return [enrich_lactating_mother(row) for row in _MEMORY_STORE.values()]


def get_lactating_mother(mother_id: str) -> Optional[dict[str, Any]]:
    row = _MEMORY_STORE.get(mother_id)
    return enrich_lactating_mother(row) if row else None


def update_lactating_mother(mother_id: str, patch: dict[str, Any]) -> Optional[dict[str, Any]]:
    row = _MEMORY_STORE.get(mother_id)
    if not row:
        return None
    for k, v in patch.items():
        if v is not None:
            row[k] = v
    return enrich_lactating_mother(row)
