"""Export compact zero-dependency JSON models (30d & 60d) for browser-side L3 scoring."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.preprocessing import StandardScaler

from ml.train import NON_FEATURE_COLS


def _encode_numeric(df: pd.DataFrame, feature_cols: list[str]) -> pd.DataFrame:
    x = df[feature_cols].copy()
    if "sex" in x.columns:
        x["sex"] = (x["sex"].astype(str).str.upper() == "M").astype(float)
    if "season" in x.columns:
        season_map = {"SUMMER": 0.0, "MONSOON": 1.0, "WINTER": 2.0}
        x["season"] = x["season"].astype(str).str.upper().map(season_map).fillna(0.0)
    for col in x.columns:
        if x[col].dtype == "bool":
            x[col] = x[col].astype(float)
        else:
            x[col] = pd.to_numeric(x[col], errors="coerce")
    return x


def _fit_compact_logistic(
    x_train: np.ndarray,
    y_train: np.ndarray,
    x_test: np.ndarray,
    y_test: np.ndarray,
    feature_cols: list[str],
    means: np.ndarray,
    scales: np.ndarray,
    seed: int,
) -> dict:
    clf = LogisticRegression(max_iter=500, random_state=seed)
    clf.fit(x_train, y_train.astype(int))
    probs = clf.predict_proba(x_test)[:, 1]
    auc = round(float(roc_auc_score(y_test, probs)), 4)

    # Fold standardization into raw weights/intercept so client only does dot-product + sigmoid
    raw_weights = clf.coef_[0] / scales
    raw_intercept = float(clf.intercept_[0] - np.sum((clf.coef_[0] * means) / scales))

    return {
        "roc_auc_test": auc,
        "intercept": round(raw_intercept, 6),
        "weights": {
            col: round(float(w), 6) for col, w in zip(feature_cols, raw_weights)
        },
        "impute_medians": {
            col: round(float(m), 4) for col, m in zip(feature_cols, means)
        },
    }


def export_compact_model(features_path: Path, out_path: Path, seed: int) -> dict:
    df = pd.read_parquet(features_path)
    train_df = df[df["split"] == "train"].reset_index(drop=True)
    test_df = df[df["split"] == "test"].reset_index(drop=True)

    feature_cols = [c for c in df.columns if c not in NON_FEATURE_COLS]
    x_tr_raw = _encode_numeric(train_df, feature_cols)
    x_te_raw = _encode_numeric(test_df, feature_cols)

    imputer = SimpleImputer(strategy="median")
    x_tr_imp = imputer.fit_transform(x_tr_raw)
    x_te_imp = imputer.transform(x_te_raw)

    scaler = StandardScaler()
    x_tr_scaled = scaler.fit_transform(x_tr_imp)
    x_te_scaled = scaler.transform(x_te_imp)

    model_30d = _fit_compact_logistic(
        x_tr_scaled,
        train_df["y_mam_sam_30d"].to_numpy(),
        x_te_scaled,
        test_df["y_mam_sam_30d"].to_numpy(),
        feature_cols,
        imputer.statistics_,
        scaler.scale_,
        seed,
    )
    model_60d = _fit_compact_logistic(
        x_tr_scaled,
        train_df["y_mam_sam_60d"].to_numpy(),
        x_te_scaled,
        test_df["y_mam_sam_60d"].to_numpy(),
        feature_cols,
        imputer.statistics_,
        scaler.scale_,
        seed + 1,
    )

    payload = {
        "schema_version": "0.1.0",
        "model_type": "compact_logistic_l3",
        "encodings": {
            "sex": {"M": 1.0, "F": 0.0},
            "season": {"SUMMER": 0.0, "MONSOON": 1.0, "WINTER": 2.0},
        },
        "thresholds": {
            "p30_yellow": 0.20,
            "p30_red": 0.55,
            "p60_yellow": 0.25,
            "p60_red": 0.60,
        },
        "model_30d": model_30d,
        "model_60d": model_60d,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Export compact JSON L3 model.")
    parser.add_argument("--features-path", type=Path, default=Path("ml/features.parquet"))
    parser.add_argument("--out", type=Path, default=Path("ml/compact_model.json"))
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    payload = export_compact_model(args.features_path, args.out, args.seed)
    print(
        f"Exported compact_model.json | 30d AUC={payload['model_30d']['roc_auc_test']} "
        f"| 60d AUC={payload['model_60d']['roc_auc_test']}"
    )


if __name__ == "__main__":
    main()
