from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import OperationalError, ProgrammingError
from sqlalchemy.orm import Session

from app.main import app
from app.services.auth import create_access_token, get_db

client = TestClient(app)


def test_health_returns_ok() -> None:
    response = client.get("/health")

    assert response.status_code == 200


def test_database_timeout_during_sync_returns_cors_readable_503(monkeypatch) -> None:
    monkeypatch.setenv("DEMO_MODE", "true")

    class UnavailableSession:
        def get(self, *_args):
            raise OperationalError(None, None, OSError("connection timed out"))

    monkeypatch.setitem(app.dependency_overrides, get_db, UnavailableSession)
    origin = "http://localhost:5173"
    response = client.post(
        "/api/v1/sync/push",
        headers={"Origin": origin, "Authorization": f"Bearer {create_access_token({'sub': 'usr_aww_3'})}"},
        json={"device_id": "test", "records": []},
    )

    assert response.status_code == 503
    assert response.headers["access-control-allow-origin"] == origin
    assert response.json() == {"detail": "Database temporarily unavailable"}


def test_unhandled_exception_is_json_and_respects_cors(monkeypatch) -> None:
    def unavailable():
        raise RuntimeError("PRIVATE_ERROR_MARKER")

    monkeypatch.setitem(app.dependency_overrides, get_db, unavailable)
    errors = TestClient(app, raise_server_exceptions=False)
    for origin, allowed in (("http://localhost:5173", True), ("https://untrusted.example", False)):
        response = errors.get("/api/v1/qa/poochhiye/health", headers={"Origin": origin})
        assert response.status_code == 500
        assert response.json() == {"detail": "Internal server error"}
        assert response.headers.get("Access-Control-Allow-Origin") == (origin if allowed else None)
        assert "PRIVATE_ERROR_MARKER" not in response.text


def test_poochhiye_health_distinguishes_reachable_db_with_missing_tables(monkeypatch) -> None:
    engine = create_engine("sqlite:///:memory:")

    def empty_db():
        with Session(engine) as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, empty_db)
    response = client.get("/api/v1/qa/poochhiye/health")
    assert response.status_code == 200
    assert response.json()["db_ok"] is True
    assert response.json()["ward_tables_ok"] is False
    engine.dispose()


def test_poochhiye_with_missing_postgres_auth_table_returns_cors_readable_503(monkeypatch) -> None:
    class MissingTable(Exception):
        sqlstate = "42P01"

    class UnmigratedSession:
        def get(self, *_args):
            raise ProgrammingError(None, None, MissingTable())

    monkeypatch.setitem(app.dependency_overrides, get_db, UnmigratedSession)
    token = create_access_token({"sub": "usr_aww_3", "role": "AWW", "ward_id": "ward_3"})
    origin = "http://localhost:5173"
    response = client.post("/api/v1/qa/poochhiye", headers={"Origin": origin, "Authorization": f"Bearer {token}"},
                           json={"question": "How many children are in my ward?"})
    assert response.status_code == 503
    assert response.headers["Access-Control-Allow-Origin"] == origin
    assert response.json() == {"detail": "Database temporarily unavailable"}
