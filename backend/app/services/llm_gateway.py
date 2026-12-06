"""Provider-agnostic LLM gateway with circuit breaker and JSON schema validation."""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import os
import time
from typing import Any, Callable, Optional

import httpx

log = logging.getLogger(__name__)

TIMEOUTS: dict[str, float] = {
    "voice": 6.0,
    "polish": 10.0,
    "cluster_agent": 10.0,
    "poochhiye_qa": 10.0,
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
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.1,
            "responseMimeType": "application/json",
        },
    }
    resp = httpx.post(url, json=body, timeout=timeout)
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


def llm_json(
    task: str,
    prompt: str,
    schema: dict[str, Any],
    validate: Callable[[dict[str, Any]], dict[str, Any]],
) -> Optional[LLMResult]:
    """Call configured LLM providers in order with circuit breaker and JSON validation."""
    order = [
        p.strip().lower()
        for p in os.getenv("LLM_PROVIDER_ORDER", "gemini,groq").split(",")
        if p.strip()
    ]
    timeout = TIMEOUTS.get(task, 10.0)

    for depth, name in enumerate(order):
        if breaker.is_open(name):
            continue
        t0 = time.perf_counter()
        try:
            raw = _generate_json_for_provider(name, prompt, schema, timeout)
            out = validate(raw)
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
            log.warning("llm_fail provider=%s task=%s err=%s", name, task, exc)

    return None
