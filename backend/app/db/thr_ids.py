"""Stable identifiers shared by the demo bundles, backend, and offline client."""

from uuid import UUID


def _hash(value: str) -> int:
    result = 2166136261
    for byte in value.encode("utf-8"):
        result = ((result ^ byte) * 16777619) & 0xffffffff
    return result


def family_code(household_id: str) -> str:
    return f"{_hash('ration:' + household_id) % 10000:04d}"


def thr_id(*parts: str) -> str:
    key = ":".join(parts)
    digits = "".join(f"{_hash(f'{index}:{key}'):08x}" for index in range(4))
    return str(UUID(digits[:12] + "8" + digits[13:16] + "8" + digits[17:]))
