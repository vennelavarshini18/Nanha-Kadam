"""Trajectory forecast estimating weeks until crossing the -2 SD MAM line."""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

WEEKS_PER_MONTH = 4.33


def forecast_weeks_to_mam(z_points: list[float]) -> dict[str, float] | None:
    """Fit a linear trend over the last 3-4 WFH z points and estimate weeks to -2.0."""
    pts = [float(z) for z in z_points if z is not None and not np.isnan(z)]
    if len(pts) < 3:
        return None
    pts = pts[-4:]
    current_z = pts[-1]
    if current_z <= -2.0:
        return None

    x = np.arange(len(pts), dtype=float)
    y = np.asarray(pts, dtype=float)
    slope, intercept = np.polyfit(x, y, 1)
    if slope >= -0.02:
        return None

    months_to_mam = (-2.0 - current_z) / slope
    weeks = max(0.5, float(months_to_mam * WEEKS_PER_MONTH))

    resid = y - (slope * x + intercept)
    spread = float(np.std(resid)) if len(pts) > 2 else 0.1
    spread_weeks = min(weeks * 0.5, abs(spread / slope) * WEEKS_PER_MONTH)

    return {
        "weeks_to_mam": round(weeks, 1),
        "low_weeks": round(max(0.5, weeks - spread_weeks), 1),
        "high_weeks": round(min(26.0, weeks + spread_weeks), 1),
        "slope_per_month": round(float(slope), 4),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Compute trajectory forecasts on test split.")
    parser.add_argument("--features-path", type=Path, default=Path("ml/features.parquet"))
    parser.add_argument("--out", type=Path, default=Path("ml/forecasts_test.parquet"))
    args = parser.parse_args()

    df = pd.read_parquet(args.features_path)
    test_df = df[df["split"] == "test"].sort_values(["child_id", "month"])

    rows: list[dict] = []
    for cid, grp in test_df.groupby("child_id", sort=False):
        res = forecast_weeks_to_mam(grp["z_wfh"].tolist())
        if res is not None:
            rows.append(
                {
                    "child_id": str(cid),
                    "asof_month": int(grp["month"].iloc[-1]),
                    **res,
                }
            )

    out_df = pd.DataFrame(rows)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    out_df.to_parquet(args.out, index=False)
    print(f"Wrote {len(out_df)} trajectory forecasts -> {args.out}")


if __name__ == "__main__":
    main()
