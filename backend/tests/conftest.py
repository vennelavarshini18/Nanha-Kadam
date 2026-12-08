from base64 import b64encode
from secrets import token_bytes, token_urlsafe

import pytest


_TEST_SIGNING_KEY = token_urlsafe(32)
_TEST_DATA_KEY = b64encode(token_bytes(32)).decode()


@pytest.fixture(scope="session", autouse=True)
def configure_storage_key():
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("DATA_ENCRYPTION_KEY", _TEST_DATA_KEY)
        yield


@pytest.fixture(autouse=True)
def configure_synthetic_auth(monkeypatch):
    monkeypatch.setenv("JWT_SECRET_KEY", _TEST_SIGNING_KEY)
    monkeypatch.setenv("DEMO_MODE", "true")
