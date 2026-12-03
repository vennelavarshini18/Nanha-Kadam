import argparse
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Placeholder CLI for future model training.")
    parser.add_argument("--train-path", type=Path, required=True)
    parser.add_argument("--test-path", type=Path, required=True)
    parser.add_argument("--seed", type=int, required=True)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    print(
        "Training placeholder ready: "
        f"train_path={args.train_path}, test_path={args.test_path}, seed={args.seed}"
    )


if __name__ == "__main__":
    main()
