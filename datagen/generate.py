"""Single deterministic CLI entrypoint for Workstream 3 dataset generation."""

from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path
from typing import Any

import pandas as pd
import yaml

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from datagen.cohort_sim import simulate_cohort
from datagen.features_and_baseline import build_features_and_baseline
from datagen.village_sim import generate_village
from datagen.who_tables import convert_all_who_tables

DEFAULT_CONFIG = PROJECT_ROOT / "datagen" / "config.yaml"


def parse_asof(value: str) -> date:
    try:
        parsed = date.fromisoformat(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("asof must use YYYY-MM-DD format") from error
    if parsed.isoformat() != value:
        raise argparse.ArgumentTypeError("asof must use YYYY-MM-DD format")
    return parsed


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Generate all Nanha Kadam Workstream 3 datasets.")
    parser.add_argument("--seed", type=int, required=True, help="Master random seed (e.g. 42)")
    parser.add_argument("--asof", type=parse_asof, required=True, metavar="YYYY-MM-DD", help="As-of date")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    return parser.parse_args()


def _write_parquet_tables(tables: dict[str, pd.DataFrame], out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, df in tables.items():
        df.to_parquet(out_dir / f"{name}.parquet", index=False)


def main() -> None:
    args = parse_args()
    config_path = args.config if args.config.is_absolute() else Path.cwd() / args.config
    with config_path.open(encoding="utf-8") as f:
        config: dict[str, Any] = yaml.safe_load(f)

    train_n = int(config["cohorts"]["train_children"])
    test_n = int(config["cohorts"]["test_children"])
    base_seed = int(args.seed)

    # 1. WHO Reference Tables -> /data/reference/who/*.csv
    who_paths = convert_all_who_tables()
    print(f"[1/7] WHO reference CSVs written: {len(who_paths)} files")

    # 2 & 6. Village Cohort -> /data/synth/village/*.parquet + /data/synth/errors.parquet
    village_tables, village_truth, errors_df = generate_village(seed=base_seed, asof_date=args.asof)
    village_dir = PROJECT_ROOT / "data" / "synth" / "village"
    _write_parquet_tables(village_tables, village_dir)
    errors_path = PROJECT_ROOT / "data" / "synth" / "errors.parquet"
    errors_path.parent.mkdir(parents=True, exist_ok=True)
    errors_df.to_parquet(errors_path, index=False)
    print(f"[2/7] Village tables written: {len(village_tables)} parquet files ({len(village_tables['children'])} children)")
    print(f"[6/7] Injected errors logged: {len(errors_df)} rows -> {errors_path.relative_to(PROJECT_ROOT)}")

    # 3. Training & Shifted Test Cohorts -> /data/synth/train/*.parquet & /data/synth/test/*.parquet
    train_tables, train_truth = simulate_cohort(
        cohort_name="train",
        n_children=train_n,
        seed=base_seed + 59,
        asof_date=args.asof,
        n_wards=20,
        ward_offset=100,
        shifted=False,
    )
    test_tables, test_truth = simulate_cohort(
        cohort_name="test",
        n_children=test_n,
        seed=base_seed + 160,
        asof_date=args.asof,
        n_wards=10,
        ward_offset=200,
        shifted=True,
    )
    _write_parquet_tables(train_tables, PROJECT_ROOT / "data" / "synth" / "train")
    _write_parquet_tables(test_tables, PROJECT_ROOT / "data" / "synth" / "test")
    print(f"[3/7] Train ({train_n} children) & Test ({test_n} children) cohorts written")

    # 4. Hidden Truth Table -> /data/synth/hidden_truth/truth.parquet
    truth_dir = PROJECT_ROOT / "data" / "synth" / "hidden_truth"
    truth_dir.mkdir(parents=True, exist_ok=True)
    truth_all = pd.concat([village_truth, train_truth, test_truth], ignore_index=True)
    truth_all.to_parquet(truth_dir / "truth.parquet", index=False)
    print(f"[4/7] Hidden truth table written: {len(truth_all)} rows")

    # 5 & 7. ML Features & WHO Baseline -> /ml/features.parquet & /ml/baseline.parquet
    features_df, baseline_df = build_features_and_baseline(train_tables, test_tables)
    ml_dir = PROJECT_ROOT / "ml"
    ml_dir.mkdir(parents=True, exist_ok=True)
    features_df.to_parquet(ml_dir / "features.parquet", index=False)
    baseline_df.to_parquet(ml_dir / "baseline.parquet", index=False)
    print(f"[5/7] ML features written: {len(features_df)} rows -> ml/features.parquet")
    print(f"[7/7] WHO baseline written: {len(baseline_df)} rows -> ml/baseline.parquet")


if __name__ == "__main__":
    main()
