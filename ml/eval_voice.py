"""200-Utterance Hindi Voice Evaluation Harness (Criterion 02)."""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = PROJECT_ROOT / "backend"
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.schemas.voice import VoiceMeasurementExtraction  # noqa: E402
from app.services.llm_gateway import get_gateway_status, llm_json  # noqa: E402
from app.services.voice_extractor import deterministic_hindi_extract  # noqa: E402

_VOICE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["weight_kg", "len_ht_cm", "muac_cm", "oedema", "symptoms", "unclear_fields"],
}


def _extract_with_optional_llm(transcript_hi: str, use_llm: bool) -> tuple[VoiceMeasurementExtraction, str]:
    if use_llm:
        gw = get_gateway_status()
        has_key = any(p["configured"] for p in gw.get("providers", []))
        if has_key:
            prompt = (
                "Extract child measurement fields from this Hindi AWW voice transcript as strict JSON with keys: "
                "child_ref (string), weight_kg (float|null 1-35), len_ht_cm (float|null 40-130), "
                "muac_cm (float|null 7-25), oedema (bool|null), "
                "symptoms (list of FEVER|DIARRHOEA|COUGH|VOMITING|LETHARGY), notes_hi (string), unclear_fields (list[str]).\n"
                f"Transcript: {transcript_hi}"
            )
            res = llm_json(
                task="voice",
                prompt=prompt,
                schema=_VOICE_SCHEMA,
                validate=lambda raw: VoiceMeasurementExtraction.model_validate(raw).model_dump(),
            )
            if res is not None:
                return VoiceMeasurementExtraction.model_validate(res.out), f"llm:{res.provider}"
    return deterministic_hindi_extract(transcript_hi), "deterministic"


def evaluate_voice(
    dataset_path: Path = Path("content/voice_test_set.jsonl"),
    out_path: Path = Path("ml/voice_eval_report.json"),
    use_llm: bool = False,
) -> dict[str, Any]:
    rows = [
        json.loads(line)
        for line in dataset_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    wt_eval_total = 0
    wt_match = 0
    wt_all_match = 0

    l0_expected_reject = 0
    l0_actual_reject = 0

    sym_tp = 0
    sym_fp = 0
    sym_fn = 0
    sym_exact = 0

    mode_counts: dict[str, int] = defaultdict(int)
    by_category: dict[str, dict[str, int]] = defaultdict(
        lambda: {"total": 0, "wt_total": 0, "wt_match": 0, "sym_tp": 0, "sym_fp": 0, "sym_fn": 0}
    )

    for row in rows:
        cat = str(row.get("category", "unknown"))
        exp = row["expected_json"]
        pred, mode = _extract_with_optional_llm(row["transcript_hi"], use_llm=use_llm)
        mode_counts[mode] += 1

        cat_stat = by_category[cat]
        cat_stat["total"] += 1

        exp_wt = exp.get("weight_kg")
        pred_wt = pred.weight_kg
        if exp_wt is not None:
            wt_eval_total += 1
            cat_stat["wt_total"] += 1
            if pred_wt is not None and abs(float(pred_wt) - float(exp_wt)) <= 0.1:
                wt_match += 1
                wt_all_match += 1
                cat_stat["wt_match"] += 1
        else:
            l0_expected_reject += 1
            if pred_wt is None or "weight_kg" in pred.unclear_fields:
                l0_actual_reject += 1
            if pred_wt is None:
                wt_all_match += 1

        exp_syms = set(exp.get("symptoms") or [])
        pred_syms = set(pred.symptoms or [])
        tp = len(exp_syms & pred_syms)
        fp = len(pred_syms - exp_syms)
        fn = len(exp_syms - pred_syms)
        sym_tp += tp
        sym_fp += fp
        sym_fn += fn
        cat_stat["sym_tp"] += tp
        cat_stat["sym_fp"] += fp
        cat_stat["sym_fn"] += fn
        if exp_syms == pred_syms:
            sym_exact += 1

    sym_prec = sym_tp / (sym_tp + sym_fp) if (sym_tp + sym_fp) > 0 else 1.0
    sym_rec = sym_tp / (sym_tp + sym_fn) if (sym_tp + sym_fn) > 0 else 1.0
    sym_f1 = (2 * sym_prec * sym_rec / (sym_prec + sym_rec)) if (sym_prec + sym_rec) > 0 else 0.0

    cat_summary: dict[str, dict[str, Any]] = {}
    for cat, st in sorted(by_category.items()):
        c_prec = st["sym_tp"] / (st["sym_tp"] + st["sym_fp"]) if (st["sym_tp"] + st["sym_fp"]) > 0 else 1.0
        c_rec = st["sym_tp"] / (st["sym_tp"] + st["sym_fn"]) if (st["sym_tp"] + st["sym_fn"]) > 0 else 1.0
        c_f1 = (2 * c_prec * c_rec / (c_prec + c_rec)) if (c_prec + c_rec) > 0 else 0.0
        cat_summary[cat] = {
            "total": st["total"],
            "weight_match_rate": round(st["wt_match"] / st["wt_total"], 4) if st["wt_total"] else 1.0,
            "symptom_f1": round(c_f1, 4),
        }

    report = {
        "total_utterances": len(rows),
        "extractor_modes": dict(mode_counts),
        "weight_match_within_0_1_kg": {
            "matched": wt_match,
            "evaluated": wt_eval_total,
            "rate": round(wt_match / wt_eval_total, 4) if wt_eval_total else 0.0,
            "overall_including_null_rate": round(wt_all_match / len(rows), 4) if rows else 0.0,
        },
        "symptom_metrics": {
            "tp": sym_tp,
            "fp": sym_fp,
            "fn": sym_fn,
            "precision": round(sym_prec, 4),
            "recall": round(sym_rec, 4),
            "f1": round(sym_f1, 4),
            "exact_set_match_rate": round(sym_exact / len(rows), 4) if rows else 0.0,
        },
        "l0_range_rejection": {
            "rejected_as_expected": l0_actual_reject,
            "expected_rejections": l0_expected_reject,
            "rejection_rate": round(l0_actual_reject / l0_expected_reject, 4) if l0_expected_reject else 0.0,
        },
        "by_category": cat_summary,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate Hindi voice extraction on 200 utterances.")
    parser.add_argument("--dataset", type=Path, default=Path("content/voice_test_set.jsonl"))
    parser.add_argument("--out", type=Path, default=Path("ml/voice_eval_report.json"))
    parser.add_argument("--use-llm", action="store_true", help="Use llm_json() when API keys are configured.")
    args = parser.parse_args()
    report = evaluate_voice(dataset_path=args.dataset, out_path=args.out, use_llm=args.use_llm)
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
