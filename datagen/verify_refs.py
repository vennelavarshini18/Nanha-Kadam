import argparse
import hashlib
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
REFERENCE_DIR = PROJECT_ROOT / "data" / "reference"
CHECKSUM_FILE = REFERENCE_DIR / "checksums.sha256"


def checksums() -> str:
    lines = []
    for path in sorted(REFERENCE_DIR.rglob("*")):
        if path.is_file() and path != CHECKSUM_FILE:
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            lines.append(f"{digest}  {path.relative_to(PROJECT_ROOT).as_posix()}")
    return "".join(f"{line}\n" for line in lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Write or verify reference file checksums.")
    parser.add_argument("--check", action="store_true", help="Verify against checksums.sha256.")
    args = parser.parse_args()
    current = checksums()
    if args.check:
        if not CHECKSUM_FILE.exists() or CHECKSUM_FILE.read_text(encoding="utf-8") != current:
            raise SystemExit("Reference checksum verification failed.")
        print("Reference checksums verified.")
        return 0
    CHECKSUM_FILE.write_text(current, encoding="utf-8")
    print(f"Wrote reference checksums to {CHECKSUM_FILE.relative_to(PROJECT_ROOT)}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
