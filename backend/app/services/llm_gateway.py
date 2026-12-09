"""Provider-agnostic LLM gateway with circuit breaker and JSON schema validation."""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import os
from pathlib import Path
import time
from typing import Any, Callable, Optional

import httpx

log = logging.getLogger(__name__)

TIMEOUTS: dict[str, float] = {
    "voice": 6.0,
    "polish": 10.0,
    "cluster_agent": 10.0,
    "poochhiye_qa": 5.0,
    "field_assist": 8.0,
    "followup_agent": 4.0,
    "impact_coach": 10.0,
    "impact_story": 10.0,
}


@dataclass
class LLMResult:
    out: dict[str, Any]
    provider: str
    fallback_depth: int
    latency_ms: int


class _CircuitBreaker:
    def __init__(self, failure_threshold: int = 3, cooldown_s: float = 60.0) -> None:
        self.failure_threshold = failure_threshold
        self.cooldown_s = cooldown_s
        self._failures: dict[str, int] = {}
        self._open_until: dict[str, float] = {}

    def is_open(self, provider: str) -> bool:
        until = self._open_until.get(provider, 0.0)
        if until > time.monotonic():
            return True
        if provider in self._open_until and until <= time.monotonic():
            del self._open_until[provider]
            self._failures[provider] = 0
        return False

    def success(self, provider: str) -> None:
        self._failures[provider] = 0
        self._open_until.pop(provider, None)

    def failure(self, provider: str) -> None:
        cnt = self._failures.get(provider, 0) + 1
        self._failures[provider] = cnt
        if cnt >= self.failure_threshold:
            self._open_until[provider] = time.monotonic() + self.cooldown_s


breaker = _CircuitBreaker()


def _call_openai_compatible(
    url: str,
    api_key: str,
    model: str,
    prompt: str,
    timeout: float,
) -> dict[str, Any]:
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    body = {
        "model": model,
        "temperature": 0.1,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "user", "content": prompt}],
    }
    resp = httpx.post(url, headers=headers, json=body, timeout=timeout)
    resp.raise_for_status()
    content = resp.json()["choices"][0]["message"]["content"]
    return json.loads(content)


def _call_gemini(api_key: str, model: str, prompt: str, timeout: float) -> dict[str, Any]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.1,
            "responseMimeType": "application/json",
        },
    }
    resp = httpx.post(url, headers={"x-goog-api-key": api_key}, json=body, timeout=timeout)
    resp.raise_for_status()
    text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
    return json.loads(text)


def _generate_json_for_provider(
    provider: str,
    prompt: str,
    schema: dict[str, Any],
    timeout: float,
) -> dict[str, Any]:
    if provider == "openai":
        key = os.getenv("OPENAI_API_KEY", "").strip()
        if not key:
            raise RuntimeError("OPENAI_API_KEY not configured")
        model = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip() or "gpt-4o-mini"
        return _call_openai_compatible(
            "https://api.openai.com/v1/chat/completions", key, model, prompt, timeout
        )
    if provider == "gemini":
        key = os.getenv("GEMINI_API_KEY", "").strip()
        if not key:
            raise RuntimeError("GEMINI_API_KEY not configured")
        model = os.getenv("GEMINI_MODEL", "gemini-2.0-flash").strip() or "gemini-2.0-flash"
        return _call_gemini(key, model, prompt, timeout)
    if provider == "groq":
        key = os.getenv("GROQ_API_KEY", "").strip()
        if not key:
            raise RuntimeError("GROQ_API_KEY not configured")
        model = os.getenv("GROQ_MODEL", "llama-3.1-8b-instant").strip() or "llama-3.1-8b-instant"
        return _call_openai_compatible(
            "https://api.groq.com/openai/v1/chat/completions", key, model, prompt, timeout
        )
    raise RuntimeError(f"Unknown LLM provider: {provider}")


_PROVIDER_ENV_KEYS: dict[str, tuple[str, str, str]] = {
    "gemini": ("GEMINI_API_KEY", "GEMINI_MODEL", "gemini-2.0-flash"),
    "groq": ("GROQ_API_KEY", "GROQ_MODEL", "llama-3.1-8b-instant"),
    "openai": ("OPENAI_API_KEY", "OPENAI_MODEL", "gpt-4o-mini"),
}


def get_provider_order() -> list[str]:
    return [
        p.strip().lower()
        for p in os.getenv("LLM_PROVIDER_ORDER", "gemini,groq").split(",")
        if p.strip()
    ]


def get_gateway_status() -> dict[str, Any]:
    order = get_provider_order()
    providers: list[dict[str, Any]] = []
    for name in order:
        key_env, model_env, default_model = _PROVIDER_ENV_KEYS.get(name, ("", "", "unknown"))
        configured = bool(key_env and os.getenv(key_env, "").strip())
        model = (
            (os.getenv(model_env, default_model).strip() or default_model)
            if model_env
            else default_model
        )
        providers.append(
            {
                "name": name,
                "configured": configured,
                "model": model,
                "breaker_open": breaker.is_open(name),
                "recent_failures": breaker._failures.get(name, 0),
            }
        )
    return {
        "provider_order": order,
        "providers": providers,
        "timeouts": dict(TIMEOUTS),
        "fallback_mode": "deterministic_hindi_template",
    }


def _load_json_safe(path: Path) -> dict[str, Any]:
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
    except Exception as exc:
        log.warning("about_ai_json_load_failed path=%s err=%s", path, exc)
    return {}


def get_about_ai_payload() -> dict[str, Any]:
    """Build consolidated AI transparency payload (gateway, redacted preview, model card)."""
    repo_root = Path(__file__).resolve().parents[3]
    eval_report = _load_json_safe(repo_root / "ml" / "eval_report.json")
    metrics = _load_json_safe(repo_root / "ml" / "metrics.json")

    return {
        "layered_authority": {
            "invariant": "final_tier >= L1_tier",
            "summary": (
                "WHO L1 clinical thresholds (SAM=RED, MAM=YELLOW) form an immutable safety floor. "
                "Later scoring can raise that tier. The browser and server use different risk evaluators. "
                "LLMs only rephrase grounded guidelines into warm Hindi and never diagnose or alter tiers."
            ),
            "layers": [
                "L0: Plausibility & duplicate checks (flags bad entries without blocking L1)",
                "L1: WHO Child Growth Standards floor (SAM=RED, MAM=YELLOW — never lowered)",
                "L2: Drift & vulnerability rules (flatline, illness, missed THR/vaccines — raise-only)",
                "L3: Compact 30/60-day model in the browser. The server uses a rule-based score.",
                "LLM: Non-diagnostic Hindi communication & supervisor brief only",
            ],
        },
        "llm_gateway": get_gateway_status(),
        "redacted_payload_preview": {
            "pii_stripped": True,
            "never_sent": ["child_name", "mother_name", "phone", "aadhaar", "gps", "photos"],
            "sample_request": {
                "child_ref": "anon_c_042",
                "age_months": 19,
                "sex": "F",
                "l1_tier": "YELLOW",
                "final_tier": "YELLOW",
                "z_wfh": -2.18,
                "muac_cm": 12.1,
                "reason_codes": ["WHO_MAM_WHZ", "DIARRHOEA_14D"],
                "guideline_ids": ["POSHAN_MAM_01", "IYCF_SICK_03"],
            },
        },
        "model_card": {
            "data_notice": "Illustrative, synthetic data",
            "eval_report": eval_report,
            "training_metrics": metrics,
        },
    }


def llm_json(
    task: str,
    prompt: str,
    schema: dict[str, Any],
    validate: Callable[[dict[str, Any]], dict[str, Any]],
) -> Optional[LLMResult]:
    """Call configured LLM providers in order with circuit breaker and JSON validation."""
    order = get_provider_order()
    timeout = TIMEOUTS.get(task, 10.0)
    deadline = time.monotonic() + timeout if task in {"poochhiye_qa", "impact_coach", "impact_story"} else None

    for depth, name in enumerate(order):
        if task == "poochhiye_qa":
            key_env, _, _ = _PROVIDER_ENV_KEYS.get(name, ("", "", ""))
            if not key_env or not os.getenv(key_env, "").strip():
                continue
        if breaker.is_open(name):
            continue
        remaining = deadline - time.monotonic() if deadline is not None else timeout
        if remaining <= 0:
            return None
        t0 = time.perf_counter()
        try:
            raw = _generate_json_for_provider(name, prompt, schema, remaining)
            out = validate(raw)
            if deadline is not None and time.monotonic() > deadline:
                return None
            latency_ms = int((time.perf_counter() - t0) * 1000)
            breaker.success(name)
            return LLMResult(
                out=out,
                provider=name,
                fallback_depth=depth,
                latency_ms=latency_ms,
            )
        except Exception as exc:
            breaker.failure(name)
            status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
            log.warning("llm_fail provider=%s task=%s error=%s status=%s", name, task, type(exc).__name__, status)

    return None
