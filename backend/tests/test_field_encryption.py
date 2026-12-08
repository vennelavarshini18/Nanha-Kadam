from datetime import date
from secrets import token_bytes

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.main import app
from app.models.core import Child, Household, LactatingMother, User, Village, Ward
from app.services.auth import create_access_token, get_db, set_user_pin
from app.utils.crypto import DataEncryptionError, decrypt_text, encrypt_text, load_key
from scripts.encrypt_existing_text import backfill


def test_field_cipher_authenticates_utf8_and_context():
    for value in ("English", "हिन्दी", ""):
        ciphertext = encrypt_text(value, "children.name")
        assert ciphertext != encrypt_text(value, "children.name")
        assert decrypt_text(ciphertext, "children.name") == value
        with pytest.raises(DataEncryptionError):
            decrypt_text(ciphertext, "children.name_hi")
        with pytest.raises(DataEncryptionError):
            decrypt_text(ciphertext, "children.name", key=token_bytes(32))
        with pytest.raises(DataEncryptionError):
            decrypt_text(ciphertext[:-4] + "AAAA", "children.name")
    assert encrypt_text(None, "children.name") is None
    assert decrypt_text(None, "children.name") is None
    assert decrypt_text("legacy", "children.name") == "legacy"


@pytest.fixture
def encrypted_database():
    engine = create_engine("sqlite://", poolclass=StaticPool,
                           connect_args={"check_same_thread": False}, hide_parameters=True)
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add(Village(village_id="vil_test", name="Village", block="Block", district="District", state="UP"))
        db.add_all([Ward(ward_id=ward, village_id="vil_test", ward_no=index)
                    for index, ward in enumerate(("ward_1", "ward_2"), 1)])
        db.add(Household(household_id="hh_test", ward_id="ward_1", wealth_q=1, head_name="माया"))
        db.add(Child(child_id="chd_test", household_id="hh_test", ward_id="ward_1",
                     name="आरव", mother_name="Maya", caregiver_phone="", dob=date(2024, 7, 1), sex="M"))
        db.add_all([User(user_id="usr_test", role="AWW", ward_id="ward_1", name="Worker"),
                    User(user_id="usr_sup", role="MUKHYA_SEVIKA", name="Supervisor")])
        db.add(LactatingMother(id="lm_test", name="माया", delivery_date="2026-10-01", postpartum_days=14,
                               delivery_type="Normal", delivery_place="Hospital", hb_g_dl=11.5, weight_kg=56,
                               maternal_muac_cm=24, bp_systolic=110, bp_diastolic=75,
                               lactation_issues=["Private note"]))
        set_user_pin(db, "usr_test", "123456")
        db.commit()
    yield engine
    engine.dispose()


def test_raw_database_and_atomic_idempotent_backfill(encrypted_database):
    with encrypted_database.begin() as connection:
        row = connection.execute(text("SELECT name, caregiver_phone, name_hi FROM children")).one()
        assert row.name.startswith("enc:v1:")
        assert row.caregiver_phone.startswith("enc:v1:")
        assert row.name_hi is None
        issues = connection.scalar(text("SELECT lactation_issues FROM lactating_mothers"))
        assert "enc:v1:" in issues and "Private note" not in issues
        connection.execute(text("UPDATE children SET name_hi = :name"), {"name": "आरव"})
    with encrypted_database.begin() as connection:
        assert backfill(connection, load_key()) == 1
        after = connection.execute(text("SELECT name, name_hi FROM children")).one()
        assert after.name == row.name
        assert after.name_hi.startswith("enc:v1:")
        assert backfill(connection, load_key()) == 0
    with Session(encrypted_database) as db:
        assert db.get(LactatingMother, "lm_test").lactation_issues == ["Private note"]
        child = db.get(Child, "chd_test")
        assert (child.name, child.name_hi, child.caregiver_phone) == ("आरव", "आरव", "")
    with encrypted_database.begin() as connection:
        connection.execute(text("UPDATE children SET name = 'legacy', name_hi = 'enc:v1:invalid'"))
    with pytest.raises(DataEncryptionError), encrypted_database.begin() as connection:
        backfill(connection, load_key())
    with encrypted_database.connect() as connection:
        assert connection.scalar(text("SELECT name FROM children")) == "legacy"


def test_rotation_updates_ciphertext_without_changing_plaintext(encrypted_database):
    old_key, new_key = load_key(), token_bytes(32)
    with encrypted_database.begin() as connection:
        original = connection.scalar(text("SELECT name FROM children"))
        assert backfill(connection, old_key, new_key) > 0
        rotated = connection.scalar(text("SELECT name FROM children"))
        assert rotated != original
        assert decrypt_text(rotated, "children.name", key=new_key) == "आरव"
        with pytest.raises(DataEncryptionError):
            decrypt_text(rotated, "children.name", key=old_key)
        assert backfill(connection, new_key) == 0


def test_maternal_access_and_pii_free_validation(encrypted_database, caplog):
    def session():
        with Session(encrypted_database) as db:
            yield db

    app.dependency_overrides[get_db] = session
    try:
        with TestClient(app) as client:
            worker = create_access_token({"sub": "usr_test", "role": "AWW", "ward_id": "ward_1"})
            headers = {"Authorization": f"Bearer {worker}"}
            for method, url in [("GET", ""), ("GET", "/lm-001"), ("PATCH", "/lm-001")]:
                path = f"/api/v1/lactating-mothers{url}"
                body = {"json": {"weight_kg": 50}} if method == "PATCH" else {}
                assert client.request(method, path, **body).status_code == 401
                assert client.request(method, path, headers=headers, **body).status_code == 403
            assert client.get("/api/v1/ward/ward_2/beneficiaries", headers=headers).status_code == 403
            supervisor = create_access_token({"sub": "usr_sup", "role": "MUKHYA_SEVIKA", "ward_id": None})
            assert client.get("/api/v1/lactating-mothers",
                              headers={"Authorization": f"Bearer {supervisor}"}).status_code == 200
            secret = "Unprintable-Private-Maya-9876543210"
            response = client.post("/api/v1/auth/login", json={"user_id": secret, "pin": secret})
            assert response.status_code == 422
            assert secret not in response.text
            assert secret not in caplog.text
    finally:
        app.dependency_overrides.pop(get_db, None)
