from __future__ import annotations

import json
import math
from pathlib import Path
import pickle
import sys

import pandas as pd

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.evaluate import evaluate_all  # noqa: E402
from ml.explain import load_reason_templates, top_reasons_for_rows  # noqa: E402
from ml.export_compact import export_compact_model  # noqa: E402
from ml.forecast import forecast_weeks_to_mam  # noqa: E402


def test_shap_explain_maps_to_reason_templates(tmp_path: Path) -> None:
    with (REPO_ROOT / "ml/model_30d.pkl").open("rb") as f:
        bundle = pickle.load(f)
    df = pd.read_parquet(REPO_ROOT / "ml/features.parquet")
    sample = df[df["split"] == "test"].head(5).reset_index(drop=True)
    templates = load_reason_templates(REPO_ROOT / "content/reason_templates.json")

    reasons = top_reasons_for_rows(
        bundle["model"], sample, bundle["feature_cols"], templates, top_k=3
    )
    assert len(reasons) == 5
    for row_reasons in reasons:
        assert len(row_reasons) == 3
        for r in row_reasons:
            assert r["feature"] in templates
            assert r["reason_code"].startswith("RSN_")
            assert len(r["reason_hi"]) > 0


def test_compact_model_export_and_inference(tmp_path: Path) -> None:
    out_path = tmp_path / "compact_model.json"
    payload = export_compact_model(REPO_ROOT / "ml/features.parquet", out_path, seed=42)
    assert out_path.exists()
    assert payload["model_30d"]["roc_auc_test"] >= 0.85
    assert payload["model_60d"]["roc_auc_test"] >= 0.85

    # Verify pure dot-product + sigmoid math on medians yields valid probability
    m30 = payload["model_30d"]
    z = m30["intercept"] + sum(
        m30["weights"][k] * m30["impute_medians"][k] for k in m30["weights"]
    )
    prob = 1.0 / (1.0 + math.exp(-z))
    assert 0.0 <= prob <= 1.0


def test_forecast_weeks_to_mam() -> None:
    assert forecast_weeks_to_mam([-1.0, -1.2]) is None
    assert forecast_weeks_to_mam([-1.5, -1.8, -2.1]) is None
    assert forecast_weeks_to_mam([-1.5, -1.4, -1.3]) is None

    res = forecast_weeks_to_mam([-1.0, -1.25, -1.5, -1.75])
    assert res is not None
    assert res["weeks_to_mam"] > 0
    assert res["low_weeks"] <= res["weeks_to_mam"] <= res["high_weeks"]
    assert res["slope_per_month"] < 0


def test_evaluate_all_report(tmp_path: Path) -> None:
    out_path = tmp_path / "eval_report.json"
    report = evaluate_all(out_path=out_path)
    assert out_path.exists()
    assert report["lgbm_30d"]["recall"] > report["who_baseline"]["recall_30d"]
    assert report["lead_time_gained"]["mean_weeks"] > 0
    assert report["data_errors_caught"]["total_injected"] > 0
    assert report["data_errors_caught"]["caught_by_l0"] > 0
    assert set(report["fairness_recall_30d"]["by_sex"].keys()) == {"M", "F"}
    ablation = report["ablation_table"]
    assert len(ablation) == 3
    assert [row["stage"] for row in ablation] == [
        "L1 WHO Only",
        "L1 + L2 Drift Rules",
        "L1 + L2 + L3 Calibrated LightGBM",
    ]
    assert ablation[2]["recall_30d"] >= ablation[1]["recall_30d"] >= ablation[0]["recall_30d"]
