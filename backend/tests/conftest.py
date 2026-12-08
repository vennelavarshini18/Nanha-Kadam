from secrets import token_urlsafe

import pytest


_TEST_SIGNING_KEY = token_urlsafe(32)


@pytest.fixture(autouse=True)
def configure_synthetic_auth(monkeypatch):
    monkeypatch.setenv("JWT_SECRET_KEY", _TEST_SIGNING_KEY)
    monkeypatch.setenv("DEMO_MODE", "true")
