import json
from app.api.v1.router import about_ai
from app.main import about_ai_root
from app.services.llm_gateway import get_gateway_status


def test_gateway_status_never_leaks_secrets(monkeypatch) -> None:
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "gemini,groq")
    monkeypatch.setenv("GEMINI_API_KEY", "secret-gemini-test-key-123")
    monkeypatch.setenv("GROQ_API_KEY", "secret-groq-test-key-456")

    gw = get_gateway_status()
    assert gw["provider_order"] == ["gemini", "groq"]
    assert len(gw["providers"]) == 2
    assert gw["providers"][0]["configured"] is True
    serialized = json.dumps(gw)
    assert "secret-gemini-test-key-123" not in serialized
    assert "secret-groq-test-key-456" not in serialized


def test_about_ai_endpoints_return_model_card_and_redacted_preview(monkeypatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "secret-key-should-not-appear")

    v1_payload = about_ai()
    root_payload = about_ai_root()
    assert v1_payload == root_payload

    assert v1_payload["layered_authority"]["invariant"] == "final_tier >= L1_tier"
    assert v1_payload["redacted_payload_preview"]["pii_stripped"] is True
    sample = v1_payload["redacted_payload_preview"]["sample_request"]
    assert "child_name" not in sample
    assert "aadhaar" not in sample

    card = v1_payload["model_card"]
    assert card["data_notice"] == "Illustrative, synthetic data"
    ablation = card["eval_report"]["ablation_table"]
    assert len(ablation) == 3
    assert [row["stage"] for row in ablation] == [
        "L1 WHO Only",
        "L1 + L2 Drift Rules",
        "L1 + L2 + L3 Calibrated LightGBM",
    ]
    assert "secret-key-should-not-appear" not in json.dumps(v1_payload)
