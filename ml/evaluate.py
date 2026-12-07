"""Honest evaluation of LightGBM vs WHO baseline on the shifted test cohort."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import pickle

import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, precision_score, recall_score, roc_auc_score

from ml.train import _prepare_features

WEEKS_PER_MONTH = 4.33


def _count_l0_caught(errors_path: Path, synth_dir: Path) -> dict[str, object]:
    if not errors_path.exists():
        return {"total_injected": 0, "caught_by_l0": 0, "catch_rate": 0.0}

    err_df = pd.read_parquet(errors_path)
    meas_frames = []
    for sub in ("village", "train", "test"):
        p = synth_dir / sub / "measurements.parquet"
        if p.exists():
            meas_frames.append(
                pd.read_parquet(p)[["child_id", "meas_id", "month_idx", "weight_kg", "len_ht_cm"]]
            )
    meas = pd.concat(meas_frames, ignore_index=True).sort_values(["child_id", "month_idx"])
    meas["prev_wt"] = meas.groupby("child_id")["weight_kg"].shift(1)
    meas["prev_ht"] = meas.groupby("child_id")["len_ht_cm"].shift(1)

    l0_flag = (
        (meas["weight_kg"] < 1.0)
        | (meas["weight_kg"] > 35.0)
        | (meas["len_ht_cm"] < 40.0)
        | (meas["len_ht_cm"] > 130.0)
        | (meas["len_ht_cm"] < meas["prev_ht"] - 0.5)
        | ((meas["weight_kg"] - meas["prev_wt"]) > 2.5)
    )
    flagged_meas_ids = set(meas.loc[l0_flag, "meas_id"])
    caught = int(err_df["meas_id"].isin(flagged_meas_ids).sum())
    total = len(err_df)
    return {
        "total_injected": total,
        "caught_by_l0": caught,
        "catch_rate": round(caught / total, 4) if total > 0 else 0.0,
    }


def evaluate_all(
    features_path: Path = Path("ml/features.parquet"),
    baseline_path: Path = Path("ml/baseline.parquet"),
    model30_path: Path = Path("ml/model_30d.pkl"),
    model60_path: Path = Path("ml/model_60d.pkl"),
    errors_path: Path = Path("data/synth/errors.parquet"),
    truth_path: Path = Path("data/synth/hidden_truth/truth.parquet"),
    synth_dir: Path = Path("data/synth"),
    out_path: Path = Path("ml/eval_report.json"),
) -> dict:
    df = pd.read_parquet(features_path)
    test_df = df[df["split"] == "test"].reset_index(drop=True)
    base_df = pd.read_parquet(baseline_path)
    merged = test_df.merge(
        base_df[["child_id", "month", "l1_class", "pred_mam_sam_who"]],
        on=["child_id", "month"],
        how="inner",
    )

    with model30_path.open("rb") as f:
        b30 = pickle.load(f)
    with model60_path.open("rb") as f:
        b60 = pickle.load(f)

    x_test, _ = _prepare_features(merged, feature_cols=b30["feature_cols"])
    p30 = b30["model"].predict_proba(x_test)[:, 1]
    p60 = b60["model"].predict_proba(x_test)[:, 1]
    merged["p30"] = p30
    merged["p60"] = p60
    merged["lgbm_flag"] = ((p30 >= 0.20) | (p60 >= 0.25)).astype(int)

    y30 = merged["y_mam_sam_30d"].to_numpy()
    y60 = merged["y_mam_sam_60d"].to_numpy()
    who_pred = merged["pred_mam_sam_who"].to_numpy()

    l2_flag = (
        (merged["flatline_2m"] == 1)
        | (
            (merged["thr_missed_streak_family"] >= 1)
            & ((merged["illness_count_60d"] >= 1) | (merged["vaccines_overdue_cnt"] >= 1))
        )
        | (merged["vaccines_overdue_cnt"] >= 1)
        | (merged["hcm_missed_streak"] >= 4)
    ).to_numpy()
    pred_l1 = (who_pred == 1).astype(int)
    pred_l1_l2 = ((who_pred == 1) | l2_flag).astype(int)
    pred_l1_l2_l3 = ((who_pred == 1) | l2_flag | (p30 >= 0.20) | (p60 >= 0.25)).astype(int)

    def _ablation_row(stage: str, preds: np.ndarray) -> dict[str, object]:
        return {
            "stage": stage,
            "recall_30d": round(float(recall_score(y30, preds, zero_division=0)), 4),
            "precision_30d": round(float(precision_score(y30, preds, zero_division=0)), 4),
            "recall_60d": round(float(recall_score(y60, preds, zero_division=0)), 4),
            "precision_60d": round(float(precision_score(y60, preds, zero_division=0)), 4),
            "flagged_pct": round(float(preds.mean() * 100.0), 2),
        }

    ablation_table = [
        _ablation_row("L1 WHO Only", pred_l1),
        _ablation_row("L1 + L2 Drift Rules", pred_l1_l2),
        _ablation_row("L1 + L2 + L3 Calibrated LightGBM", pred_l1_l2_l3),
    ]

    # Lead time gained (weeks earlier than WHO-only first flag)
    lead_weeks: list[float] = []
    for _, grp in merged.groupby("child_id", sort=False):
        who_months = grp.loc[grp["pred_mam_sam_who"] == 1, "month"]
        if who_months.empty:
            continue
        first_who = int(who_months.min())
        lgbm_months = grp.loc[grp["lgbm_flag"] == 1, "month"]
        if not lgbm_months.empty:
            first_lgbm = int(lgbm_months.min())
            if first_lgbm <= first_who:
                lead_weeks.append((first_who - first_lgbm) * WEEKS_PER_MONTH)

    # Fairness checks by sex and ward_id (30d recall)
    sex_recall = {}
    for sx, grp in merged.groupby("sex"):
        sex_recall[str(sx)] = round(
            float(recall_score(grp["y_mam_sam_30d"], (grp["p30"] >= 0.20).astype(int), zero_division=0)),
            4,
        )
    ward_recalls = [
        float(recall_score(grp["y_mam_sam_30d"], (grp["p30"] >= 0.20).astype(int), zero_division=0))
        for _, grp in merged.groupby("ward_id")
    ]

    # Missed cases breakdown (analytical-only using truth.parquet)
    missed_mask = (merged["y_mam_sam_30d"] == 1) & (merged["lgbm_flag"] == 0)
    missed_summary: dict[str, object] = {
        "missed_30d_rows": int(missed_mask.sum()),
        "total_30d_positive_rows": int((merged["y_mam_sam_30d"] == 1).sum()),
    }
    if truth_path.exists():
        truth_df = pd.read_parquet(truth_path)
        t_test = truth_df[truth_df["cohort"] == "test"][["child_id", "month", "archetype"]]
        m_arch = merged.loc[missed_mask, ["child_id", "month"]].merge(
            t_test, on=["child_id", "month"], how="left"
        )
        missed_summary["by_archetype"] = {
            str(k): int(v) for k, v in m_arch["archetype"].value_counts().to_dict().items()
        }

    report = {
        "cohort": "shifted_test",
        "test_rows": len(merged),
        "lgbm_30d": {
            "roc_auc": round(float(roc_auc_score(y30, p30)), 4),
            "pr_auc": round(float(average_precision_score(y30, p30)), 4),
            "recall": round(float(recall_score(y30, (p30 >= 0.20).astype(int), zero_division=0)), 4),
            "precision": round(float(precision_score(y30, (p30 >= 0.20).astype(int), zero_division=0)), 4),
        },
        "lgbm_60d": {
            "roc_auc": round(float(roc_auc_score(y60, p60)), 4),
            "pr_auc": round(float(average_precision_score(y60, p60)), 4),
            "recall": round(float(recall_score(y60, (p60 >= 0.25).astype(int), zero_division=0)), 4),
            "precision": round(float(precision_score(y60, (p60 >= 0.25).astype(int), zero_division=0)), 4),
        },
        "who_baseline": {
            "recall_30d": round(float(recall_score(y30, who_pred, zero_division=0)), 4),
            "precision_30d": round(float(precision_score(y30, who_pred, zero_division=0)), 4),
            "recall_60d": round(float(recall_score(y60, who_pred, zero_division=0)), 4),
            "precision_60d": round(float(precision_score(y60, who_pred, zero_division=0)), 4),
        },
        "lead_time_gained": {
            "mean_weeks": round(float(np.mean(lead_weeks)), 2) if lead_weeks else 0.0,
            "median_weeks": round(float(np.median(lead_weeks)), 2) if lead_weeks else 0.0,
            "children_evaluated": len(lead_weeks),
        },
        "data_errors_caught": _count_l0_caught(errors_path, synth_dir),
        "fairness_recall_30d": {
            "by_sex": sex_recall,
            "ward_min": round(min(ward_recalls), 4) if ward_recalls else 0.0,
            "ward_max": round(max(ward_recalls), 4) if ward_recalls else 0.0,
        },
        "missed_cases": missed_summary,
        "ablation_table": ablation_table,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate ML models vs WHO baseline.")
    parser.add_argument("--out", type=Path, default=Path("ml/eval_report.json"))
    args = parser.parse_args()
    report = evaluate_all(out_path=args.out)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
