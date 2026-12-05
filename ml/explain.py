"""SHAP-based reason builder mapping top ML features to Hindi reason templates."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import pickle
from typing import Any

import numpy as np
import pandas as pd
import shap

from ml.train import _prepare_features


def load_reason_templates(path: Path = Path("content/reason_templates.json")) -> dict[str, dict[str, Any]]:
    items = json.loads(path.read_text(encoding="utf-8"))
    return {item["feature"]: item for item in items}


def compute_shap_matrix(calibrated_model: Any, x: pd.DataFrame) -> np.ndarray:
    """Average TreeExplainer SHAP values across CV-calibrated LightGBM estimators."""
    shap_sum = np.zeros((len(x), x.shape[1]), dtype=float)
    estimators = [cc.estimator for cc in calibrated_model.calibrated_classifiers_]
    for est in estimators:
        explainer = shap.TreeExplainer(est)
        vals = explainer.shap_values(x)
        if isinstance(vals, list):
            vals = vals[1]
        shap_sum += np.asarray(vals, dtype=float)
    return shap_sum / len(estimators)


def top_reasons_for_rows(
    calibrated_model: Any,
    df_rows: pd.DataFrame,
    feature_cols: list[str],
    templates: dict[str, dict[str, Any]],
    top_k: int = 3,
) -> list[list[dict[str, Any]]]:
    """Return top-k SHAP reasons mapped to reason_code and Hindi text per row."""
    x, _ = _prepare_features(df_rows, feature_cols=feature_cols)
    shap_mat = compute_shap_matrix(calibrated_model, x)

    results: list[list[dict[str, Any]]] = []
    for row_idx in range(len(df_rows)):
        row_shap = shap_mat[row_idx]
        # Prefer positive risk contributors; fall back to largest absolute contributors
        pos_idx = [i for i, v in enumerate(row_shap) if v > 0]
        if len(pos_idx) >= top_k:
            ranked = sorted(pos_idx, key=lambda i: row_shap[i], reverse=True)[:top_k]
        else:
            ranked = sorted(range(len(row_shap)), key=lambda i: abs(row_shap[i]), reverse=True)[:top_k]

        row_reasons: list[dict[str, Any]] = []
        for col_idx in ranked:
            feat = feature_cols[col_idx]
            tmpl = templates.get(feat, {})
            row_reasons.append(
                {
                    "feature": feat,
                    "reason_code": f"RSN_{feat.upper()}",
                    "contribution": round(float(row_shap[col_idx]), 4),
                    "reason_hi": tmpl.get("reason_hi", feat),
                }
            )
        results.append(row_reasons)
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Compute SHAP top reasons for test rows.")
    parser.add_argument("--model-path", type=Path, default=Path("ml/model_30d.pkl"))
    parser.add_argument("--features-path", type=Path, default=Path("ml/features.parquet"))
    parser.add_argument("--templates-path", type=Path, default=Path("content/reason_templates.json"))
    parser.add_argument("--out", type=Path, default=Path("ml/shap_sample.json"))
    parser.add_argument("--limit", type=int, default=20)
    args = parser.parse_args()

    with args.model_path.open("rb") as f:
        bundle = pickle.load(f)
    model = bundle["model"]
    feature_cols = bundle["feature_cols"]

    df = pd.read_parquet(args.features_path)
    test_df = df[df["split"] == "test"].head(args.limit).reset_index(drop=True)
    templates = load_reason_templates(args.templates_path)

    reasons = top_reasons_for_rows(model, test_df, feature_cols, templates, top_k=3)
    output = [
        {
            "child_id": str(test_df.loc[i, "child_id"]),
            "month": int(test_df.loc[i, "month"]),
            "reasons": reasons[i],
        }
        for i in range(len(test_df))
    ]
    args.out.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Wrote SHAP explanations for {len(output)} rows -> {args.out}")


if __name__ == "__main__":
    main()
