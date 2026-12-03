import argparse
from datetime import date
from pathlib import Path
from typing import Any

import yaml

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG = PROJECT_ROOT / "datagen" / "config.yaml"
OUTPUT_DIRECTORIES = {
    "village": PROJECT_ROOT / "data" / "synth" / "village",
    "train": PROJECT_ROOT / "data" / "synth" / "train",
    "test": PROJECT_ROOT / "data" / "synth" / "test",
}


def parse_asof(value: str) -> date:
    try:
        parsed = date.fromisoformat(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("asof must use YYYY-MM-DD format") from error
    if parsed.isoformat() != value:
        raise argparse.ArgumentTypeError("asof must use YYYY-MM-DD format")
    return parsed


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Validate cohort settings and prepare output.")
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--asof", type=parse_asof, required=True, metavar="YYYY-MM-DD")
    parser.add_argument("--cohort", choices=("village", "train", "test"), default="village")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    return parser.parse_args()


def cohort_parameters(config: dict[str, Any], cohort: str) -> str:
    if cohort == "village":
        village = config["village"]
        counts = village["wards"]
        total = sum(counts.values())
        return f"village={village['name']}, wards={len(counts)}, children={total}"
    count = config["cohorts"][f"{cohort}_children"]
    return f"children={count}"


def main() -> None:
    args = parse_args()
    config_path = args.config if args.config.is_absolute() else Path.cwd() / args.config
    with config_path.open(encoding="utf-8") as config_file:
        config = yaml.safe_load(config_file)
    if not isinstance(config, dict):
        raise ValueError(f"Expected a YAML mapping in {config_path}")

    OUTPUT_DIRECTORIES[args.cohort].mkdir(parents=True, exist_ok=True)
    print(
        f"Ready: seed={args.seed}, asof_date={args.asof.isoformat()}, "
        f"cohort={args.cohort}, {cohort_parameters(config, args.cohort)}"
    )


if __name__ == "__main__":
    main()
