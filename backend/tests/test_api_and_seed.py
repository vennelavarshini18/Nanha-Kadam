"""End-to-end tests for DB seeding, WHO/L2 derived tables, RBAC, sync LWW, and voice extraction."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
import sys
from types import SimpleNamespace
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
import app.models  # noqa: F401
from app.main import app as fastapi_app
from app.models.hero import VoiceLog
from app.services.auth import get_db
from app.services.seed_db import seed_database_from_village


@pytest.fixture(scope="module")
def test_client_and_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    with TestingSessionLocal() as db:
        seed_counts = seed_database_from_village(db, asof=date(2026, 10, 15))
        assert seed_counts["children"] == 208
        assert seed_counts["risk"] == 208
        assert seed_counts["ward_metrics_weekly"] == 5

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    fastapi_app.dependency_overrides[get_db] = override_get_db
    with TestClient(fastapi_app) as client:
        yield client, TestingSessionLocal
    fastapi_app.dependency_overrides.clear()


def _login(client: TestClient, user_id: str, pin: str = "1234") -> str:
    resp = client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": pin})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def test_rbac_and_children_scoping(test_client_and_session) -> None:
    client, _ = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    sup_token = _login(client, "usr_sup_01")

    # Unauthenticated rejected
    assert client.get("/api/v1/children").status_code == 401

    # AWW 3 sees only Ward 3 children; forbidden from Ward 4 or supervisor endpoint
    r_own = client.get("/api/v1/children", headers={"Authorization": f"Bearer {aww3_token}"})
    assert r_own.status_code == 200
    assert all(c["ward_id"] == "ward_3" for c in r_own.json())

    r_other = client.get("/api/v1/children?ward_id=ward_4", headers={"Authorization": f"Bearer {aww3_token}"})
    assert r_other.status_code == 403

    r_sup_forbid = client.get("/api/v1/supervisor/wards", headers={"Authorization": f"Bearer {aww3_token}"})
    assert r_sup_forbid.status_code == 403

    # Supervisor sees all five wards with flags based on the recorded drift rate and count.
    r_sup = client.get("/api/v1/supervisor/wards", headers={"Authorization": f"Bearer {sup_token}"})
    assert r_sup.status_code == 200
    wards = {w["ward_id"]: w for w in r_sup.json()}
    assert len(wards) == 5
    assert wards["ward_3"]["cluster_flag"] is True
    for ward in wards.values():
        assert ward["cluster_flag"] == (ward["drift_rate"] > 0.15 and ward["drift_n"] >= 5)
    assert any(not ward["cluster_flag"] for ward in wards.values())


def test_measurement_scoring_and_risk_evaluate(test_client_and_session) -> None:
    client, _ = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    headers = {"Authorization": f"Bearer {aww3_token}"}

    children = client.get("/api/v1/children", headers=headers).json()
    target_cid = children[0]["child_id"]

    r_meas = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": f"meas_test_{uuid.uuid4().hex[:8]}",
            "child_id": target_cid,
            "date": "2026-10-16",
            "age_days": 430,
            "weight_kg": 9.4,
            "len_ht_cm": 76.5,
            "meas_type": "LENGTH",
            "muac_cm": 13.5,
            "oedema": False,
        },
    )
    assert r_meas.status_code == 201, r_meas.text
    mdata = r_meas.json()
    assert mdata["z_wfh"] is not None

    r_eval = client.post(
        "/api/v1/risk/evaluate",
        headers=headers,
        json={"child_id": target_cid, "asof": "2026-10-16"},
    )
    assert r_eval.status_code == 200, r_eval.text
    rdata = r_eval.json()
    assert rdata["risk"]["tier"] in {"GREEN", "YELLOW", "RED"}
    assert len(rdata["reasons"]) >= 1


def test_voice_extract_hindi(test_client_and_session, monkeypatch) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    client, _ = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    r = client.post(
        "/api/v1/voice/extract",
        headers={"Authorization": f"Bearer {aww3_token}"},
        json={
            "user_id": "usr_aww_3",
            "transcript_hi": "आरव का वजन ७.४ किलो लंबाई 70.0 सेमी बांह 12.1 और दस्त बुखार है",
            "asr_conf": 0.92,
        },
    )
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["child_ref"] == ""
    assert data["notes_hi"] == ""
    assert data["weight_kg"] == 7.4
    assert data["len_ht_cm"] == 70.0
    assert data["muac_cm"] == 12.1
    assert set(data["symptoms"]) >= {"DIARRHOEA", "FEVER"}


@pytest.mark.parametrize(
    ("transcript", "oedema", "symptoms", "unclear_oedema"),
    [
        ("No fever, no oedema", False, [], False),
        ("बुखार और सूजन नहीं है, दस्त है", False, ["DIARRHOEA"], False),
        ("bukhar nahi, sujan nahin, khansi hai", False, ["COUGH"], False),
        ("No fever or edema, but cough is present", False, ["COUGH"], False),
        ("No fever and oedema is present", True, [], False),
        ("बुखार है और सूजन है", True, ["FEVER"], False),
        ("सूजन नहीं है, पैरों में सूजन है", None, [], True),
        ("वजन 8.2 किलो लंबाई 72 सेमी", None, [], False),
    ],
)
def test_voice_extract_negated_findings(
    test_client_and_session, monkeypatch, transcript, oedema, symptoms, unclear_oedema,
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    client, _ = test_client_and_session
    token = _login(client, "usr_aww_3")
    response = client.post(
        "/api/v1/voice/extract",
        headers={"Authorization": f"Bearer {token}"},
        json={"user_id": "usr_aww_3", "transcript_hi": transcript},
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["oedema"] is oedema
    assert data["symptoms"] == symptoms
    assert ("oedema" in data["unclear_fields"]) is unclear_oedema


def test_voice_provider_receives_only_measurement_numbers_and_audit_omits_transcript(
    test_client_and_session, monkeypatch,
) -> None:
    model_output = json.dumps({
        "child_ref": "example", "weight_kg": 8.2, "oedema": True, "symptoms": ["FEVER", "COUGH"],
    })
    prompts = []

    def create(**kwargs):
        prompts.append(kwargs["messages"][0]["content"])
        return SimpleNamespace(content=[SimpleNamespace(text=model_output)])

    messages = SimpleNamespace(create=create)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    monkeypatch.setitem(
        sys.modules, "anthropic", SimpleNamespace(Anthropic=lambda **_: SimpleNamespace(messages=messages)),
    )
    client, sessions = test_client_and_session
    token = _login(client, "usr_aww_3")
    response = client.post(
        "/api/v1/voice/extract",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "user_id": "usr_aww_3",
            "transcript_hi": "आरव, फोन 9000000001, पता गाँव रामपुर। वजन आठ दशमलव दो किलो। बुखार नहीं है, सूजन नहीं है, खांसी है",
        },
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["weight_kg"] == 8.2
    assert data["oedema"] is False
    assert data["symptoms"] == ["COUGH"]
    assert len(prompts) == 1
    assert json.loads(prompts[0].splitlines()[-1]) == {"weight_kg": "आठ दशमलव दो"}
    assert data["child_ref"] == data["notes_hi"] == ""
    with sessions() as db:
        log = db.query(VoiceLog).order_by(VoiceLog.ts.desc()).first()
        assert log.transcript_hi == ""
        assert log.extracted_json == data

    typed = client.post("/api/v1/voice/extract", headers={"Authorization": f"Bearer {token}"}, json={
        "user_id": "usr_aww_3", "transcript_hi": "आरव का वजन 8.1 किलो",
    })
    assert typed.status_code == 200 and typed.json()["weight_kg"] == 8.1
    assert len(prompts) == 1


def test_sync_push_lww_and_pull(test_client_and_session) -> None:
    client, _ = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    headers = {"Authorization": f"Bearer {aww3_token}"}

    children = client.get("/api/v1/children", headers=headers).json()
    cid = children[0]["child_id"]
    cuuid = str(uuid.uuid4())
    note_id = f"note_sync_{uuid.uuid4().hex[:8]}"
    t1 = datetime(2026, 10, 16, 10, 0, tzinfo=timezone.utc).isoformat()
    t0 = datetime(2026, 10, 16, 9, 0, tzinfo=timezone.utc).isoformat()

    # Push version 2
    r1 = client.post(
        "/api/v1/sync/push",
        headers=headers,
        json={
            "device_id": "dev_test_01",
            "records": [
                {
                    "table": "asha_notes",
                    "client_uuid": cuuid,
                    "updated_at": t1,
                    "version": 2,
                    "payload": {
                        "note_id": note_id,
                        "child_id": cid,
                        "ward_id": "ward_3",
                        "date": "2026-10-16",
                        "author": "usr_aww_3",
                        "text_hi": "नया नोट",
                    },
                }
            ],
        },
    )
    assert r1.status_code == 200, r1.text
    assert r1.json()["accepted"] == 1

    # Stale version 1 must conflict
    r2 = client.post(
        "/api/v1/sync/push",
        headers=headers,
        json={
            "device_id": "dev_test_01",
            "records": [
                {
                    "table": "asha_notes",
                    "client_uuid": cuuid,
                    "updated_at": t0,
                    "version": 1,
                    "payload": {
                        "note_id": note_id,
                        "child_id": cid,
                        "ward_id": "ward_3",
                        "date": "2026-10-16",
                        "author": "usr_aww_3",
                        "text_hi": "पुराना नोट",
                    },
                }
            ],
        },
    )
    assert r2.status_code == 200
    assert cuuid in r2.json()["conflicts"]
    assert r2.json()["rejected_indices"] == [0]

    # Two changes for the same record can have different outcomes in one push.
    mixed = client.post(
        "/api/v1/sync/push",
        headers=headers,
        json={
            "device_id": "dev_test_01",
            "records": [
                {
                    "table": "asha_notes", "client_uuid": cuuid, "updated_at": t0, "version": 1,
                    "payload": {"note_id": note_id, "child_id": cid},
                },
                {
                    "table": "asha_notes", "client_uuid": cuuid, "updated_at": t1, "version": 3,
                    "payload": {"note_id": note_id, "child_id": cid, "text_hi": "सुधारा गया नोट"},
                },
            ],
        },
    )
    assert mixed.status_code == 200, mixed.text
    assert mixed.json()["accepted"] == 1
    assert mixed.json()["rejected_indices"] == [0]

    r_pull = client.get(
        "/api/v1/sync/pull",
        params={"since": "2026-10-16T08:00:00Z"},
        headers=headers,
    )
    assert r_pull.status_code == 200
    assert any(rec["client_uuid"] == cuuid for rec in r_pull.json()["records"])


def test_delayed_offline_measurement_is_visible_to_another_device(test_client_and_session) -> None:
    sender, _ = test_client_and_session
    sender_headers = {"Authorization": f"Bearer {_login(sender, 'usr_aww_3')}"}
    with TestClient(fastapi_app) as receiver:
        receiver_headers = {"Authorization": f"Bearer {_login(receiver, 'usr_aww_3')}"}
        child = sender.get("/api/v1/children", headers=sender_headers).json()[0]
        first_pull = receiver.get("/api/v1/sync/pull", headers=receiver_headers)
        assert first_pull.status_code == 200, first_pull.text
        cursor = first_pull.json()["server_ts"]
        device_time = (datetime.fromisoformat(cursor.replace("Z", "+00:00")) - timedelta(days=7)).isoformat()
        record = {
            "table": "measurements",
            "client_uuid": str(uuid.uuid4()),
            "updated_at": device_time,
            "version": 1,
            "payload": {
                "meas_id": f"meas_delayed_{uuid.uuid4().hex[:8]}",
                "child_id": child["child_id"],
                "ward_id": "ward_3",
                "date": "2026-10-16",
                "measured_at": device_time,
                "age_days": 430,
                "weight_kg": 9.4,
                "len_ht_cm": 76.5,
                "meas_type": "LENGTH",
                "muac_cm": 13.5,
                "received_at": device_time,
            },
        }

        def push(change):
            response = sender.post(
                "/api/v1/sync/push", headers=sender_headers,
                json={"device_id": "field-device", "records": [change]},
            )
            assert response.status_code == 200, response.text
            assert response.json()["accepted"] == 1
            assert response.json()["conflicts"] == []

        def pull_after(since):
            response = receiver.get("/api/v1/sync/pull", headers=receiver_headers, params={"since": since})
            assert response.status_code == 200, response.text
            result = response.json()
            records = [row for row in result["records"] if row["client_uuid"] == record["client_uuid"]]
            return result["server_ts"], records

        push(record)
        cursor, changes = pull_after(cursor)
        assert len(changes) == 1
        assert datetime.fromisoformat(changes[0]["updated_at"].replace("Z", "+00:00")) == datetime.fromisoformat(device_time)
        assert "received_at" not in changes[0]["payload"]

        push(record)
        cursor, changes = pull_after(cursor)
        assert changes == []

        # An offline deletion must also reach devices whose cursor is ahead of the device clock.
        deletion = {
            **record,
            "version": 2,
            "deleted_at": device_time,
            "payload": {"meas_id": record["payload"]["meas_id"], "child_id": child["child_id"]},
        }
        push(deletion)
        _, changes = pull_after(cursor)
        assert len(changes) == 1
        assert changes[0]["version"] == 2
        assert datetime.fromisoformat(changes[0]["deleted_at"].replace("Z", "+00:00")) == datetime.fromisoformat(device_time)


def test_l0_guardian_and_measurement_audit(test_client_and_session) -> None:
    client, SessionLocal = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    headers = {"Authorization": f"Bearer {aww3_token}"}

    children = client.get("/api/v1/children", headers=headers).json()
    target_cid = children[0]["child_id"]

    # 1. Shrinking height (e.g. 50.0 cm) without confirm_override -> 422 with SHRINKING_HEIGHT
    r_warn = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": f"meas_l0_warn_{uuid.uuid4().hex[:8]}",
            "child_id": target_cid,
            "date": "2026-10-17",
            "age_days": 431,
            "weight_kg": 7.6,
            "len_ht_cm": 50.0,
            "meas_type": "LENGTH",
            "entry_method": "VOICE",
            "confirm_override": False,
        },
    )
    assert r_warn.status_code == 422, r_warn.text
    detail = r_warn.json()["detail"]
    assert detail["requires_confirmation"] is True
    assert "SHRINKING_HEIGHT" in detail["flags"]

    # 2. Confirm override saves Measurement + MeasurementAudit with guardian_msg
    meas_id_ok = f"meas_l0_ok_{uuid.uuid4().hex[:8]}"
    r_ok = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": meas_id_ok,
            "child_id": target_cid,
            "date": "2026-10-17",
            "age_days": 431,
            "weight_kg": 9.5,
            "len_ht_cm": 71.2,
            "meas_type": "LENGTH",
            "entry_method": "VOICE",
            "device_id": "dev_android_01",
            "confirm_override": True,
        },
    )
    assert r_ok.status_code == 201, r_ok.text
    assert "SHRINKING_HEIGHT" in r_ok.json()["dq_flags"]

    from app.models.core import MeasurementAudit

    with SessionLocal() as db:
        audit = db.get(MeasurementAudit, meas_id_ok)
        assert audit is not None
        assert audit.entered_by == "usr_aww_3"
        assert audit.entry_method == "VOICE"
        assert audit.device_id == "dev_android_01"
        assert audit.accepted is True
        assert audit.guardian_msg is not None


def test_ward_queue_endpoint(test_client_and_session) -> None:
    client, _ = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    headers = {"Authorization": f"Bearer {aww3_token}"}

    # AWW 3 forbidden from Ward 4 queue
    r_forbid = client.get("/api/v1/ward/ward_4/queue", headers=headers)
    assert r_forbid.status_code == 403

    # AWW 3 gets <= 3 top actions ordered RED then YELLOW
    r_q = client.get("/api/v1/ward/ward_3/queue?asof=2026-10-15", headers=headers)
    assert r_q.status_code == 200, r_q.text
    q = r_q.json()
    assert q["ward_id"] == "ward_3"
    assert len(q["top_actions"]) <= 3
    assert len(q["top_actions"]) >= 1
    ranks = [{"RED": 0, "YELLOW": 1, "GREEN": 2}[a["tier"]] for a in q["top_actions"]]
    assert ranks == sorted(ranks)
    assert isinstance(q["overdue_followups"], list)
    assert isinstance(q["scheduled_weighings"], list)


def test_referral_lifecycle_and_hindi_slip(test_client_and_session) -> None:
    client, SessionLocal = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    headers = {"Authorization": f"Bearer {aww3_token}"}

    children = client.get("/api/v1/children", headers=headers).json()
    target_cid = children[0]["child_id"]

    # 1. Create referral (GENERATED)
    r_create = client.post(
        "/api/v1/referral",
        headers=headers,
        json={
            "child_id": target_cid,
            "criteria": "SAM_WITH_COMPLICATIONS",
            "facility_id": "fac_nrc_01",
        },
    )
    assert r_create.status_code == 201, r_create.text
    ref_data = r_create.json()
    ref_id = ref_data["ref_id"]
    assert ref_data["status"] == "GENERATED"

    # 2. Transition GENERATED -> SENT -> ADMITTED -> DISCHARGED
    for next_status in ("SENT", "ADMITTED", "DISCHARGED"):
        r_upd = client.patch(
            f"/api/v1/referral/{ref_id}/status",
            headers=headers,
            json={"status": next_status},
        )
        assert r_upd.status_code == 200, r_upd.text
        assert r_upd.json()["status"] == next_status

    # Verify ReferralEvent audit trail
    from app.models.hero import ReferralEvent

    with SessionLocal() as db:
        events = db.query(ReferralEvent).filter(ReferralEvent.ref_id == ref_id).all()
        assert [e.status for e in events] == ["GENERATED", "SENT", "ADMITTED", "DISCHARGED"]

    # 3. Render printable Hindi HTML slip
    r_slip = client.get(f"/api/v1/referral/{ref_id}/slip", headers=headers)
    assert r_slip.status_code == 200
    assert "text/html" in r_slip.headers["content-type"]
    assert "पोषण पुनर्वास केंद्र (NRC) रेफरल पर्ची" in r_slip.text
    assert "SAM_WITH_COMPLICATIONS" in r_slip.text


def test_rag_grounded_guidelines(test_client_and_session) -> None:
    client, _ = test_client_and_session
    aww3_token = _login(client, "usr_aww_3")
    headers = {"Authorization": f"Bearer {aww3_token}"}

    # 1. Retrieve MoHFW/MoWCD snippets by age_band & trigger
    r_kb = client.get(
        "/api/v1/rag/guidelines",
        params={"age_band": "6_24M", "trigger": "SAM_WHZ", "top_k": 2},
        headers=headers,
    )
    assert r_kb.status_code == 200, r_kb.text
    snippets = r_kb.json()
    assert len(snippets) == 2
    assert all(s["source"] for s in snippets)
    assert any("SAM" in s["chunk_id"] or "NRC" in s["chunk_id"] for s in snippets)

    # 2. Grounded action advice with citations
    r_act = client.get("/api/v1/rag/action/ACT_0_6M_RED_SAM_WHZ", headers=headers)
    assert r_act.status_code == 200, r_act.text
    adv = r_act.json()
    assert adv["action_code"] == "ACT_0_6M_RED_SAM_WHZ"
    assert len(adv["citations"]) >= 1
    assert adv["citations"][0]["source"]

    # 3. Risk evaluate includes grounded citations
    children = client.get("/api/v1/children", headers=headers).json()
    r_eval = client.post(
        "/api/v1/risk/evaluate",
        headers=headers,
        json={"child_id": children[0]["child_id"], "asof": "2026-10-15"},
    )
    assert r_eval.status_code == 200, r_eval.text
    assert len(r_eval.json()["citations"]) >= 1


def test_all_ward_referral_contexts_sync_and_print(test_client_and_session):
    client, _ = test_client_and_session
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    initial_nrc_count = client.get("/api/v1/supervisor/summary", headers=supervisor).json()["unconfirmed_nrc_count"]
    cases = [
        ("ROUTINE_REVIEW", "fac_phc_01"),
        ("GROWTH_REVIEW", "fac_phc_01"),
        ("IMMUNISATION_REVIEW", "fac_phc_01"),
        ("URGENT_ASSESSMENT", "fac_phc_01"),
        ("NRC_ASSESSMENT", "fac_nrc_01"),
    ]
    for number in range(1, 6):
        ward = f"ward_{number}"
        headers = {"Authorization": f"Bearer {_login(client, f'usr_aww_{number}')}"}
        child_id = client.get("/api/v1/children", headers=headers).json()[0]["child_id"]
        for criterion, facility in cases:
            ref_id = f"ref_zone_{number}_{criterion.lower()}"
            record = {
                "table": "referrals",
                "client_uuid": str(uuid.uuid4()),
                "updated_at": "2026-10-16T10:00:00Z",
                "payload": {
                    "ref_id": ref_id, "child_id": child_id, "ward_id": ward, "facility_id": facility,
                    "created": "2026-10-16T10:00:00Z", "criteria": criterion,
                    "status": "SENT", "sent_confirmed": True,
                },
            }
            push = client.post("/api/v1/sync/push", headers=headers, json={"device_id": "pwa-referral", "records": [record]})
            assert push.status_code == 200 and push.json()["accepted"] == 1, push.text
            slip = client.get(f"/api/v1/referral/{ref_id}/slip", headers=headers)
            assert slip.status_code == 200, slip.text
            assert ("NRC" in slip.text) == (facility == "fac_nrc_01")
            if facility == "fac_phc_01":
                route = f"/api/v1/referral/{ref_id}/status"
                assert client.patch(route, headers=supervisor, json={"status": "ADMITTED"}).status_code == 422
                result = client.patch(route, headers=supervisor, json={"status": "COMPLETED"})
                assert result.status_code == 200 and result.json()["status"] == "COMPLETED", result.text
        other = {"Authorization": f"Bearer {_login(client, f'usr_aww_{number % 5 + 1}')}"}
        assert client.get(f"/api/v1/referral/{ref_id}/slip", headers=other).status_code == 403
    summary = client.get("/api/v1/supervisor/summary", headers=supervisor).json()
    assert summary["unconfirmed_nrc_count"] == initial_nrc_count + 5
