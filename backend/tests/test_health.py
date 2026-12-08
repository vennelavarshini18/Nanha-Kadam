from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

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
