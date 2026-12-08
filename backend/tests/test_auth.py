from datetime import datetime, timedelta, timezone
from hashlib import sha256

import pytest
from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.main import app
from app.models.core import User, Ward
from app.models.schema_meta import SchemaMeta
from app.services.auth import create_access_token, get_db


@pytest.fixture
def auth_client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    with sessions() as db:
        db.add(Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3"))
        db.add_all([
            User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="Demo worker"),
            User(user_id="usr_unprovisioned", role="AWW", ward_id="ward_3", name="Unprovisioned worker"),
            User(user_id="usr_provisioned", role="AWW", ward_id="ward_3", name="Provisioned worker"),
        ])
        db.add(SchemaMeta(
            key="user_pin:usr_provisioned",
            value=sha256(b"5176").hexdigest(),
            applied_at=datetime.now(timezone.utc),
        ))
        db.commit()

    def override_get_db():
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client, sessions
    finally:
        app.dependency_overrides.pop(get_db)
        engine.dispose()


def _login(client, user_id, pin):
    return client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": pin})


def test_shared_pins_require_explicit_demo_mode_and_a_matching_demo_account(auth_client, monkeypatch):
    client, _ = auth_client
    monkeypatch.delenv("DEMO_MODE", raising=False)
    for pin in ("1234", "0000", "2026"):
        assert _login(client, "usr_aww_3", pin).status_code == 401

    monkeypatch.setenv("DEMO_MODE", "true")
    assert _login(client, "usr_unprovisioned", "1234").status_code == 401
    assert _login(client, "usr_provisioned", "1234").status_code == 401
    result = _login(client, "usr_aww_3", "1234")
    assert result.status_code == 200, result.text
    assert result.json()["demo_mode"] is True
    headers = {"Authorization": f"Bearer {result.json()['access_token']}"}
    assert client.get("/api/v1/auth/session", headers=headers).status_code == 200
    assert client.post(
        "/api/v1/auth/pin", headers=headers, json={"current_pin": "1234", "new_pin": "539864"},
    ).status_code == 403

    monkeypatch.setenv("DEMO_MODE", "false")
    assert client.get("/api/v1/auth/session", headers=headers).status_code == 401


def test_api_rejects_sign_in_without_a_signing_key(auth_client, monkeypatch):
    client, _ = auth_client
    monkeypatch.setenv("DEMO_MODE", "false")
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    assert _login(client, "usr_provisioned", "5176").status_code == 503


@pytest.mark.parametrize("signing_key", ["", "short-key"])
def test_demo_login_works_with_a_temporary_key(auth_client, monkeypatch, signing_key):
    client, _ = auth_client
    monkeypatch.setenv("JWT_SECRET_KEY", signing_key)
    login = _login(client, "usr_aww_3", "1234")
    assert login.status_code == 200, login.text
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/v1/auth/session", headers=headers).status_code == 200
    assert _login(client, "usr_unprovisioned", "1234").status_code == 401


def test_provisioned_pin_and_session_profile(auth_client, monkeypatch):
    client, sessions = auth_client
    monkeypatch.setenv("DEMO_MODE", "false")
    result = _login(client, "usr_provisioned", "5176")
    assert result.status_code == 200, result.text
    headers = {"Authorization": f"Bearer {result.json()['access_token']}"}

    assert client.get("/api/v1/auth/session").status_code == 401
    profile = client.get("/api/v1/auth/session", headers=headers)
    assert profile.status_code == 200, profile.text
    assert profile.headers["Cache-Control"] == "no-store"
    account = profile.json()
    account.pop("offline_access")
    assert account == {
        "user_id": "usr_provisioned", "role": "AWW", "ward_id": "ward_3", "demo_mode": False,
    }
    assert client.post("/api/v1/demo/reset", headers=headers).status_code == 403

    invalid = client.post(
        "/api/v1/auth/pin", headers=headers, json={"current_pin": "0000", "new_pin": "539864"},
    )
    assert invalid.status_code == 400
    changed = client.post(
        "/api/v1/auth/pin", headers=headers, json={"current_pin": "5176", "new_pin": "539864"},
    )
    assert changed.status_code == 204, changed.text
    assert _login(client, "usr_provisioned", "5176").status_code == 401
    assert _login(client, "usr_provisioned", "539864").status_code == 200
    with sessions() as db:
        stored = db.get(SchemaMeta, "user_pin:usr_provisioned").value
        assert stored.startswith("pbkdf2-sha256-600000$")
        assert len(stored.split("$")) == 3


def test_offline_access_is_signed_scoped_and_rejected_as_api_credentials(auth_client):
    client, _ = auth_client
    login = _login(client, "usr_aww_3", "1234")
    assert login.status_code == 200, login.text
    offline_access = login.json()["offline_access"]
    grant = offline_access["grant"]
    claims = jwt.decode(
        grant, offline_access["public_key"], algorithms=["ES256"], audience="nanha-kadam-offline",
    )
    assert claims["user_id"] == "usr_aww_3"
    assert claims["role"] == "AWW"
    assert claims["ward_id"] == "ward_3"
    assert claims["exp"] - claims["iat"] == 7 * 24 * 60 * 60
    assert client.get("/api/v1/auth/session", headers={"Authorization": f"Bearer {grant}"}).status_code == 401


def test_token_expiry_is_distinct_from_a_changed_account_scope(auth_client):
    client, sessions = auth_client
    payload = {"sub": "usr_aww_3", "role": "AWW", "ward_id": "ward_3"}
    expired_token = create_access_token(payload, expires_delta=timedelta(minutes=-1))
    headers = {"Authorization": f"Bearer {expired_token}"}
    result = client.get("/api/v1/auth/session", headers=headers)
    assert result.status_code == 401
    assert result.json()["detail"] == "Session expired"

    with sessions() as db:
        db.get(User, "usr_aww_3").ward_id = "ward_4"
        db.commit()
    result = client.get("/api/v1/auth/session", headers=headers)
    assert result.status_code == 401
    assert result.json()["detail"] == "Account scope changed"
