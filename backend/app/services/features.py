"""Feature flag loader for config/features.json."""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

from fastapi import HTTPException, status

PROJECT_ROOT = Path(__file__).resolve().parents[3]
FEATURES_PATH = PROJECT_ROOT / "config" / "features.json"


@lru_cache(maxsize=1)
def load_feature_flags() -> dict[str, bool]:
    if not FEATURES_PATH.exists():
        return {}
    with FEATURES_PATH.open("r", encoding="utf-8") as fh:
        raw = json.load(fh)
    return {str(k): bool(v) for k, v in raw.items()}


def is_feature_enabled(flag: str, default: bool = False) -> bool:
    env_key = f"FEATURE_{flag.upper()}"
    if env_key in os.environ:
        return os.environ[env_key].strip().lower() in {"1", "true", "yes", "on"}
    return load_feature_flags().get(flag, default)


def require_feature(flag: str) -> None:
    if not is_feature_enabled(flag):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "feature_disabled", "feature": flag},
        )
