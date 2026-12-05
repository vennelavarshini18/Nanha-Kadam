"""LightGBM v1 calibrated early-risk model training and baseline comparison."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import pickle

from lightgbm import LGBMClassifier
import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.metrics import average_precision_score, precision_score, recall_score, roc_auc_score

NON_FEATURE_COLS = {
    "child_id",
    "ward_id",
    "month",
    "split",
    "is_currently_green_t",
    "y_mam_sam_30d",
    "y_mam_sam_60d",
}
FORBIDDEN_TRUTH_COLS = {"archetype", "true_wfh_z", "true_weight"}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train calibrated LightGBM v1 early-risk models.")
    parser.add_argument("--features-path", type=Path, default=Path("ml/features.parquet"))
    parser.add_argument("--baseline-path", type=Path, default=Path("ml/baseline.parquet"))
    parser.add_argument("--out-dir", type=Path, default=Path("ml"))
    parser.add_argument("--seed", type=int, default=42)
    return parser.parse_args()


def _prepare_features(df: pd.DataFrame, feature_cols: list[str] | None = None) -> tuple[pd.DataFrame, list[str]]:
    leakage = set(df.columns) & FORBIDDEN_TRUTH_COLS
    if leakage:
        raise RuntimeError(f"Hidden truth leakage detected in features: {sorted(leakage)}")

    if feature_cols is None:
        feature_cols = [c for c in df.columns if c not in NON_FEATURE_COLS]

    x = df[feature_cols].copy()
    for col in x.columns:
        if x[col].dtype == "object" or str(x[col].dtype) == "category":
            x[col] = x[col].astype("category")
        elif x[col].dtype == "bool":
            x[col] = x[col].astype(int)
    return x, feature_cols


def _train_calibrated_lgbm(
    x_train: pd.DataFrame,
    y_train: pd.Series,
    seed: int,
) -> CalibratedClassifierCV:
    base = LGBMClassifier(
        n_estimators=120,
        learning_rate=0.05,
        num_leaves=31,
        min_child_samples=30,
        subsample=0.8,
        colsample_bytree=0.8,
        random_state=seed,
        n_jobs=-1,
        verbose=-1,
    )
    cal = CalibratedClassifierCV(estimator=base, method="isotonic", cv=3)
    cal.fit(x_train, y_train.astype(int))
    return cal


def _eval_binary(y_true: np.ndarray, probs: np.ndarray, threshold: float = 0.20) -> dict[str, float]:
    preds = (probs >= threshold).astype(int)
    return {
        "roc_auc": round(float(roc_auc_score(y_true, probs)), 4),
        "pr_auc": round(float(average_precision_score(y_true, probs)), 4),
        "recall": round(float(recall_score(y_true, preds, zero_division=0)), 4),
        "precision": round(float(precision_score(y_true, preds, zero_division=0)), 4),
        "threshold": threshold,
    }


def main() -> None:
    args = parse_args()
    df = pd.read_parquet(args.features_path)
    train_df = df[df["split"] == "train"].reset_index(drop=True)
    test_df = df[df["split"] == "test"].reset_index(drop=True)

    x_train, feature_cols = _prepare_features(train_df)
    x_test, _ = _prepare_features(test_df, feature_cols=feature_cols)

    model_30d = _train_calibrated_lgbm(x_train, train_df["y_mam_sam_30d"], args.seed)
    model_60d = _train_calibrated_lgbm(x_train, train_df["y_mam_sam_60d"], args.seed + 1)

    p30 = model_30d.predict_proba(x_test)[:, 1]
    p60 = model_60d.predict_proba(x_test)[:, 1]

    metrics: dict[str, object] = {
        "seed": args.seed,
        "train_rows": len(train_df),
        "test_rows": len(test_df),
        "feature_count": len(feature_cols),
        "lgbm_30d": _eval_binary(test_df["y_mam_sam_30d"].to_numpy(), p30, threshold=0.20),
        "lgbm_60d": _eval_binary(test_df["y_mam_sam_60d"].to_numpy(), p60, threshold=0.25),
    }

    if args.baseline_path.exists():
        base_df = pd.read_parquet(args.baseline_path)
        merged = test_df[["child_id", "month"]].merge(
            base_df, on=["child_id", "month"], how="inner"
        )
        if len(merged) == len(test_df):
            who_pred = merged["pred_mam_sam_who"].to_numpy()
            metrics["who_baseline_30d"] = {
                "recall": round(float(recall_score(merged["y_mam_sam_30d"], who_pred, zero_division=0)), 4),
                "precision": round(float(precision_score(merged["y_mam_sam_30d"], who_pred, zero_division=0)), 4),
            }
            metrics["who_baseline_60d"] = {
                "recall": round(float(recall_score(merged["y_mam_sam_60d"], who_pred, zero_division=0)), 4),
                "precision": round(float(precision_score(merged["y_mam_sam_60d"], who_pred, zero_division=0)), 4),
            }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    with (args.out_dir / "model_30d.pkl").open("wb") as f:
        pickle.dump({"model": model_30d, "feature_cols": feature_cols}, f)
    with (args.out_dir / "model_60d.pkl").open("wb") as f:
        pickle.dump({"model": model_60d, "feature_cols": feature_cols}, f)
    (args.out_dir / "metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")

    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
