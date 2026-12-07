"""Validate all P4 authored & content datasets in /content/."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pyarrow.parquet as pq

CONTENT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = CONTENT_DIR.parent
sys.path.insert(0, str(PROJECT_ROOT))

from datagen.who_zscore import z_wfh  # noqa: E402

try:
    import jsonschema
    HAS_JSONSCHEMA = True
except ImportError:
    HAS_JSONSCHEMA = False


def _validate_voice_extraction_manual(obj: dict, enums: dict) -> list[str]:
    errors = []
    required = [
        "child_ref",
        "weight_kg",
        "len_ht_cm",
        "muac_cm",
        "oedema",
        "symptoms",
        "notes_hi",
        "unclear_fields",
    ]
    for key in required:
        if key not in obj:
            errors.append(f"missing required key {key}")
    extra = set(obj.keys()) - set(required)
    if extra:
        errors.append(f"extra keys {extra}")
    if not isinstance(obj.get("child_ref"), str):
        errors.append("child_ref must be str")
    for num_k in ("weight_kg", "len_ht_cm", "muac_cm"):
        val = obj.get(num_k)
        if val is not None and not isinstance(val, (int, float)):
            errors.append(f"{num_k} must be number or null")
    oed = obj.get("oedema")
    if oed is not None and not isinstance(oed, bool):
        errors.append("oedema must be bool or null")
    allowed_sym = set(enums["enums"]["illness_type"])
    syms = obj.get("symptoms", [])
    if not isinstance(syms, list) or not all(s in allowed_sym for s in syms):
        errors.append(f"invalid symptoms: {syms}")
    if not isinstance(obj.get("notes_hi"), str):
        errors.append("notes_hi must be str")
    uf = obj.get("unclear_fields", [])
    if not isinstance(uf, list) or not all(isinstance(x, str) for x in uf):
        errors.append("unclear_fields must be list[str]")
    return errors


def main() -> int:
    results: list[tuple[str, bool, str]] = []

    # 1. Load schemas
    enums = json.loads((CONTENT_DIR / "schemas" / "enums.json").read_text(encoding="utf-8"))
    voice_schema = json.loads(
        (CONTENT_DIR / "schemas" / "voice_extraction.schema.json").read_text(encoding="utf-8")
    )

    # 2. Action Library
    actions = json.loads((CONTENT_DIR / "action_library.json").read_text(encoding="utf-8"))
    action_codes = {a["action_code"] for a in actions}
    expected_bands = {"0_6M", "6_24M", "24_36M", "36_72M"}
    expected_tiers = set(enums["enums"]["tier"])
    expected_triggers = {
        "SAM_WHZ",
        "SAM_MUAC",
        "SAM_OEDEMA",
        "MAM_WHZ",
        "MAM_MUAC",
        "FLATLINE",
        "SILENT_DROPOFF",
        "MISSED_VACCINE",
        "HCM_ABSENCE_5D",
        "ROUTINE_FOLLOWUP",
    }
    seen_bands = {a["age_band"] for a in actions}
    seen_tiers = {a["tier"] for a in actions}
    seen_triggers = {a["trigger"] for a in actions}
    ok_act = (
        len(action_codes) == len(actions)
        and expected_bands <= seen_bands
        and expected_tiers <= seen_tiers
        and expected_triggers <= seen_triggers
    )
    results.append((
        "action_library.json",
        ok_act,
        f"{len(actions)} actions, {len(seen_bands)} bands, {len(seen_tiers)} tiers, {len(seen_triggers)} triggers",
    ))

    # 3. Reason Templates vs /ml/features.parquet
    reasons = json.loads((CONTENT_DIR / "reason_templates.json").read_text(encoding="utf-8"))
    reason_features = {r["feature"] for r in reasons}
    feat_cols = pq.read_table(PROJECT_ROOT / "ml" / "features.parquet").column_names
    missing_cols = [c for c in feat_cols if c not in reason_features]
    ok_reasons = len(missing_cols) == 0 and all(
        r["direction"] in ("positive_risk", "protective") and bool(r["reason_hi"].strip())
        for r in reasons
    )
    results.append((
        "reason_templates.json",
        ok_reasons,
        f"{len(reasons)} templates; {len(feat_cols) - len(missing_cols)}/{len(feat_cols)} ML columns covered",
    ))

    # 4. Sunaiye Scripts & Guideline KB
    scripts = json.loads((CONTENT_DIR / "sunaiye_scripts.json").read_text(encoding="utf-8"))
    ok_scripts = 8 <= len(scripts) <= 12 and all(
        bool(s.get("source", "").strip()) and bool(s.get("script_hi", "").strip()) for s in scripts
    )
    results.append(("sunaiye_scripts.json", ok_scripts, f"{len(scripts)} scripts, all with non-empty source"))

    kb = json.loads((CONTENT_DIR / "guideline_kb.json").read_text(encoding="utf-8"))
    ok_kb = 20 <= len(kb) <= 25 and all(
        bool(k.get("source", "").strip()) and bool(k.get("content_hi", "").strip()) for k in kb
    )
    results.append(("guideline_kb.json", ok_kb, f"{len(kb)} chunks, all with non-empty source"))

    # 5. UIP Schedule
    uip = json.loads((CONTENT_DIR / "uip_schedule.json").read_text(encoding="utf-8"))
    dose_codes = {u["dose_code"] for u in uip}
    required_doses = {"BCG", "OPV-0", "HEPB-0", "PENTA-1", "JE-1", "JE-2", "MR-1", "MR-2", "DPT-BOOSTER-2"}
    ok_uip = required_doses <= dose_codes and all(bool(u.get("name_hi", "").strip()) for u in uip)
    results.append(("uip_schedule.json", ok_uip, f"{len(uip)} vaccine doses (incl. JE-1, JE-2)"))

    # 6. Abhyas Cases
    abhyas = json.loads((CONTENT_DIR / "abhyas_cases.json").read_text(encoding="utf-8"))
    pc = abhyas["practice_cases"]
    quiz = abhyas["spot_the_error_quiz"]
    pillars = {c["age_pillar"] for c in pc}
    expected_pillars = {"0–6m", "6–12m", "12–24m", "36–72m"}
    all_case_actions = {code for c in pc for code in c["expected_action_codes"]}
    ok_abhyas = (
        len(pc) == 8
        and expected_pillars <= pillars
        and len(quiz) == 6
        and all(c.get("is_practice") is True for c in pc)
        and all_case_actions <= action_codes
    )
    results.append(("abhyas_cases.json", ok_abhyas, f"{len(pc)} practice cases (all 4 pillars + stretch), {len(quiz)} quiz items"))

    # 7. Voice Test Set (~200 lines)
    voice_lines = (CONTENT_DIR / "voice_test_set.jsonl").read_text(encoding="utf-8").splitlines()
    voice_errors = []
    for i, line in enumerate(voice_lines, 1):
        rec = json.loads(line)
        exp = rec["expected_json"]
        if HAS_JSONSCHEMA:
            try:
                jsonschema.validate(instance=exp, schema=voice_schema)
            except jsonschema.ValidationError as exc:
                voice_errors.append(f"line {i}: {exc.message}")
        errs = _validate_voice_extraction_manual(exp, enums)
        if errs:
            voice_errors.append(f"line {i}: {errs}")
    ok_voice = len(voice_lines) >= 200 and len(voice_errors) == 0
    results.append((
        "voice_test_set.jsonl",
        ok_voice,
        f"{len(voice_lines)} utterances validated against voice_extraction.schema.json (errors={len(voice_errors)})",
    ))

    # 8. Demo Scenarios & Aarav WHO z_wfh verification
    demo = json.loads((CONTENT_DIR / "demo_scenarios.json").read_text(encoding="utf-8"))
    aarav = next(c for c in demo["scripted_cast"] if c["child_id"] == "chd_demo_aarav")
    m2 = next(t for t in aarav["trajectory"] if t["month_idx"] == 2)
    recomputed_z = z_wfh(m2["weight_kg"], m2["len_ht_cm"], aarav["sex"], m2["age_days"], m2["meas_type"])
    ok_aarav = abs(recomputed_z - (-1.60)) <= 0.05 and abs(recomputed_z - m2["z_wfh"]) <= 0.001
    # Also check Ramesh voice extraction against voice schema
    ramesh = next(c for c in demo["scripted_cast"] if c["child_id"] == "chd_demo_ramesh")
    ramesh_errs = _validate_voice_extraction_manual(ramesh["voice_demo"]["expected_extraction"], enums)
    ok_demo = ok_aarav and len(ramesh_errs) == 0
    results.append((
        "demo_scenarios.json",
        ok_demo,
        f"Aarav M2 z_wfh={recomputed_z:.4f} (target -1.60+-0.05); cast={len(demo['scripted_cast'])}",
    ))

    # 9. Synthetic Names & ASHA Note Templates
    names = json.loads((CONTENT_DIR / "names_synthetic.json").read_text(encoding="utf-8"))
    total_names = (
        len(names["boys_first_names"])
        + len(names["girls_first_names"])
        + len(names["adult_female_names"])
        + len(names["surnames"])
    )
    ok_names = total_names >= 120
    results.append(("names_synthetic.json", ok_names, f"{total_names} fictional UP names/surnames"))

    asha = json.loads((CONTENT_DIR / "asha_note_templates.json").read_text(encoding="utf-8"))
    ok_asha = len(asha) >= 20 and all(bool(a.get("text_hi", "").strip()) for a in asha)
    results.append(("asha_note_templates.json", ok_asha, f"{len(asha)} Hindi ASHA note templates"))

    # 10. Local Food Items (food_items.json)
    kb_chunks = json.loads((CONTENT_DIR / "guideline_kb.json").read_text(encoding="utf-8"))
    kb_ids = {k["chunk_id"] for k in kb_chunks}
    foods = json.loads((CONTENT_DIR / "food_items.json").read_text(encoding="utf-8"))
    food_ids = [f.get("food_id") for f in foods]
    age_bands = {f.get("age_band") for f in foods}
    under_12_ok = all(bool(f.get("safety_note_hi", "").strip()) for f in foods if f.get("min_months", 99) < 12)
    trigger_counts = {
        tag: sum(1 for f in foods if tag in f.get("tags", []))
        for tag in ("EBF", "FLATLINE", "SILENT_DROPOFF", "HCM_DROPOFF")
    }
    ok_foods = (
        len(foods) >= 25
        and len(set(food_ids)) == len(foods)
        and {"0_6M", "6_24M", "24_36M", "36_72M"} <= age_bands
        and all(0 <= f.get("min_months", -1) <= f.get("max_months", -1) <= 72 for f in foods)
        and all(bool(f.get("name_hi", "").strip()) and bool(f.get("tip_hi", "").strip()) for f in foods)
        and all(f.get("kb_snippet_id") in kb_ids for f in foods)
        and under_12_ok
        and all(cnt >= 3 for cnt in trigger_counts.values())
    )
    results.append(("food_items.json", ok_foods, f"{len(foods)} local foods (triggers >= 3, under-12m safety checked)"))

    # 11. Golden Parity Contract Files
    golden_dir = CONTENT_DIR.parent / "contract-tests" / "golden"
    expected_golden = [
        "kalman.json",
        "l1_classify.json",
        "l2_flags.json",
        "merge_tier.json",
        "forecast.json",
        "vaccine_status.json",
        "whatif.json",
    ]
    golden_counts = {}
    for gname in expected_golden:
        gpath = golden_dir / gname
        if gpath.exists():
            data = json.loads(gpath.read_text(encoding="utf-8"))
            if isinstance(data, list):
                golden_counts[gname] = len(data)
    ok_golden = len(golden_counts) == len(expected_golden) and all(c > 0 for c in golden_counts.values())
    total_vectors = sum(golden_counts.values())
    results.append(("contract-tests/golden/*", ok_golden, f"{len(golden_counts)}/{len(expected_golden)} suites, {total_vectors} vectors"))

    # Print summary table
    print("\n=== Nanha Kadam P4 Content Validation Summary ===")
    all_pass = True
    for name, ok, detail in results:
        status = "PASS" if ok else "FAIL"
        if not ok:
            all_pass = False
        print(f"[{status}] {name:<26} | {detail}")

    return 0 if all_pass else 1


if __name__ == "__main__":
    raise SystemExit(main())
