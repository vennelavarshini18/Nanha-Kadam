"""1D Local-Linear Kalman Growth Filter + Split Conformal Risk Calibration (F11 + L2)."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd


def _normal_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def kalman_trajectory(
    dates_days: np.ndarray | list[float],
    z_obs: np.ndarray | list[float],
    obs_var: float = 0.04,
    proc_var_z: float = 1e-4,
    proc_var_v: float = 1e-6,
    flatline_velocity_threshold: float = -0.002,
    interval_z_80: float = 1.28,
) -> dict[str, Any]:
    """Run a 1D local-linear Kalman filter over (dates_days, z_obs).

    State vector x = [z, v]^T where z is latent WHZ and v is growth velocity (z-units/day).
    """
    t = np.asarray(dates_days, dtype=float)
    z = np.asarray(z_obs, dtype=float)
    if len(t) == 0 or len(t) != len(z):
        raise ValueError("dates_days and z_obs must be non-empty and equal length")

    order = np.argsort(t)
    t = t[order]
    z = z[order]

    x = np.array([float(z[0]), 0.0], dtype=float)
    P = np.diag([float(obs_var), 1e-3])
    H = np.array([[1.0, 0.0]], dtype=float)
    eye2 = np.eye(2, dtype=float)

    for i in range(1, len(z)):
        dt = max(float(t[i] - t[i - 1]), 1.0)
        F = np.array([[1.0, dt], [0.0, 1.0]], dtype=float)
        Q = np.array([[proc_var_z * dt, 0.0], [0.0, proc_var_v * dt]], dtype=float)

        # Predict
        x = F @ x
        P = F @ P @ F.T + Q

        # Update
        y = float(z[i]) - float((H @ x)[0])
        S = float((H @ P @ H.T)[0, 0]) + float(obs_var)
        K = (P @ H.T)[:, 0] / S
        x = x + K * y
        P = (eye2 - np.outer(K, H)) @ P

    z_hat = float(x[0])
    v_hat = float(x[1])
    v_std = float(math.sqrt(max(0.0, float(P[1, 1]))))

    if v_std > 1e-12:
        flatline_prob = _normal_cdf((flatline_velocity_threshold - v_hat) / v_std)
    else:
        flatline_prob = 1.0 if v_hat < flatline_velocity_threshold else 0.0

    forecast = None
    if len(z) >= 3 and v_hat < flatline_velocity_threshold:
        if z_hat > -2.0:
            target, threshold_z = "MAM", -2.0
        elif z_hat > -3.0:
            target, threshold_z = "SAM", -3.0
        else:
            target, threshold_z = None, 0.0

        if target is not None:
            weeks_mid = (threshold_z - z_hat) / (v_hat * 7.0)
            if 0.0 < weeks_mid <= 12.0:
                v_steep = min(-1e-6, v_hat - interval_z_80 * v_std)
                v_gentle = v_hat + interval_z_80 * v_std
                weeks_low_raw = (threshold_z - z_hat) / (v_steep * 7.0)
                weeks_high_raw = (
                    (threshold_z - z_hat) / (v_gentle * 7.0)
                    if v_gentle < -1e-6
                    else weeks_mid * 1.35
                )
                weeks_low = max(1, min(12, int(math.floor(weeks_low_raw))))
                weeks_high = max(weeks_low, min(12, int(math.ceil(weeks_high_raw))))
                forecast = {
                    "target": target,
                    "weeks_low": weeks_low,
                    "weeks_mid": round(float(weeks_mid), 2),
                    "weeks_high": weeks_high,
                }

    return {
        "z_filtered": round(z_hat, 6),
        "velocity_per_day": round(v_hat, 8),
        "velocity_std": round(v_std, 8),
        "flatline_prob": round(float(flatline_prob), 6),
        "forecast": forecast,
    }


def _score_compact_submodel(
    submodel: dict[str, Any],
    df: pd.DataFrame,
    encodings: dict[str, dict[str, float]] | None = None,
) -> np.ndarray:
    weights = submodel["weights"]
    medians = submodel.get("impute_medians", {})
    enc = encodings or {}
    logits = np.full(len(df), float(submodel.get("intercept", 0.0)), dtype=float)
    for col, w in weights.items():
        default_val = float(medians.get(col, 0.0))
        if col in df.columns:
            series = df[col]
            if col in enc:
                series = series.map(enc[col])
            vals = pd.to_numeric(series, errors="coerce").fillna(default_val).to_numpy(dtype=float)
        else:
            vals = np.full(len(df), default_val, dtype=float)
        logits += float(w) * vals
    logits = np.clip(logits, -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-logits))


def conformal_interval(p: float, q: float) -> list[float]:
    return [round(max(0.0, float(p) - float(q)), 4), round(min(1.0, float(p) + float(q)), 4)]


def calibrate_split_conformal(
    features_path: Path = Path("ml/features.parquet"),
    compact_model_path: Path = Path("ml/compact_model.json"),
    alpha: float = 0.1,
    cal_size: int = 500,
    seed: int = 42,
) -> dict[str, Any]:
    """Compute finite-sample split conformal quantiles (q_30d, q_60d) and test coverage."""
    df = pd.read_parquet(features_path)
    with compact_model_path.open("r", encoding="utf-8") as f:
        compact = json.load(f)

    val_df = df[df["split"] == "val"]
    if len(val_df) > cal_size:
        cal_df = val_df.sample(n=cal_size, random_state=seed)
    else:
        cal_df = val_df
    test_df = df[df["split"] == "test"]

    n = len(cal_df)
    level = min(1.0, math.ceil((n + 1) * (1.0 - alpha)) / max(1, n))

    encodings = compact.get("encodings", {})

    def _fit_target(submodel: dict[str, Any], target_col: str) -> tuple[float, float]:
        p_cal = _score_compact_submodel(submodel, cal_df, encodings)
        y_cal = cal_df[target_col].astype(float).to_numpy()
        scores = np.abs(y_cal - p_cal)
        q = float(np.quantile(scores, level, method="higher"))

        p_test = _score_compact_submodel(submodel, test_df, encodings)
        y_test = test_df[target_col].astype(float).to_numpy()
        covered = (y_test >= np.maximum(0.0, p_test - q)) & (y_test <= np.minimum(1.0, p_test + q))
        return round(q, 4), round(float(np.mean(covered)), 4)

    q_30d, cov_30d = _fit_target(compact["model_30d"], "y_mam_sam_30d")
    q_60d, cov_60d = _fit_target(compact["model_60d"], "y_mam_sam_60d")

    return {
        "alpha": alpha,
        "cal_n": int(n),
        "q_30d": q_30d,
        "q_60d": q_60d,
        "test_coverage_30d": cov_30d,
        "test_coverage_60d": cov_60d,
    }


def generate_golden_cases() -> list[dict[str, Any]]:
    raw_cases = [
        ("declining_to_mam", [0, 30, 60, 90], [-0.9, -1.2, -1.5, -1.8]),
        ("noisy_flatline", [0, 30, 60, 90], [-1.4, -1.45, -1.42, -1.44]),
        ("recovering_child", [0, 30, 60], [-1.8, -1.5, -1.2]),
        ("single_point", [0], [-1.2]),
    ]
    return [
        {
            "id": case_id,
            "input": {"dates_days": dates_days, "z_obs": z_obs},
            "expected": kalman_trajectory(dates_days, z_obs),
        }
        for case_id, dates_days, z_obs in raw_cases
    ]


def main() -> None:
    parser = argparse.ArgumentParser(description="Calibrate conformal intervals and write Kalman golden contract.")
    parser.add_argument("--features-path", type=Path, default=Path("ml/features.parquet"))
    parser.add_argument("--compact-model", type=Path, default=Path("ml/compact_model.json"))
    parser.add_argument("--golden-out", type=Path, default=Path("contract-tests/golden/kalman.json"))
    args = parser.parse_args()

    conformal_meta = calibrate_split_conformal(args.features_path, args.compact_model)

    with args.compact_model.open("r", encoding="utf-8") as f:
        compact = json.load(f)
    compact["conformal"] = conformal_meta
    with args.compact_model.open("w", encoding="utf-8") as f:
        json.dump(compact, f, indent=2)

    golden = generate_golden_cases()
    args.golden_out.parent.mkdir(parents=True, exist_ok=True)
    with args.golden_out.open("w", encoding="utf-8") as f:
        json.dump(golden, f, indent=2)

    print(f"Updated {args.compact_model} with conformal={conformal_meta}")
    print(f"Wrote {args.golden_out} ({len(golden)} cases)")


if __name__ == "__main__":
    main()
