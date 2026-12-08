"""Agent review, permission and sync invariants on fictional ward data."""

from datetime import datetime, timezone
from uuid import uuid4

from app.models.core import Action, AshaNote, Child, FollowupEvent, Measurement, Risk, SupplyReport, Thr, VhsndSession, VhsndWeightCheck
from app.services import followup_agent
from app.services.llm_gateway import LLMResult
from test_vhsnd_f2 import _login, vhsnd_client  # noqa: F401


DATE = "2026-10-15"
WHEN = datetime(2026, 10, 15, 9, tzinfo=timezone.utc)
RATION = "thr:chd_vh_due"
WEIGH = "weigh:ses_followup"


def _headers(client, worker):
    return {"Authorization": f"Bearer {_login(client, worker)}"}


def _seed(factory, *, stockout=True, existing=False):
    with factory() as db:
        db.get(Child, "chd_vh_due").name = "Private Name"
        for period in ("2026-09", "2026-10"):
            db.add(Thr(child_id="chd_vh_due", ward_id="ward_3", period=period, collected=False))
        db.add(AshaNote(note_id="note_followup", child_id="chd_vh_due", ward_id="ward_3",
                        date=WHEN.date(), author="usr_aww_3", text_hi="Private household note"))
        db.add(VhsndSession(session_id="ses_followup", ward_id="ward_3", session_date=WHEN.date(),
                            started_at=WHEN, scale_label="A1"))
        if stockout:
            db.add(SupplyReport(report_id="supply_followup", ward_id="ward_3", month="2026-10",
                                kind="STOCKOUT", reported_by="usr_aww_3", reported_at=WHEN))
        if existing:
            db.add(Action(action_id="existing_thr", child_id="chd_vh_due", tier="YELLOW", trigger="THR",
                          action_code="ACT_YELLOW_THR_FOLLOWUP", created=WHEN, due=WHEN.date()))
        db.flush()
        db.add(VhsndWeightCheck(
            session_id="ses_followup", ward_id="ward_3", eligible_count=5, shifted_count=4, direction="LOWER",
            samples=[], received_at=WHEN,
        ))
        db.commit()


def _cases(client, headers):
    result = client.get("/api/v1/followups", params={"asof": DATE}, headers=headers)
    assert result.status_code == 200, result.text
    return {case["case_id"]: case for case in result.json()["cases"]}


def _record(case, kind="APPROVE", action=None):
    return {
        "table": "followup_events", "client_uuid": str(uuid4()), "updated_at": "2026-10-15T10:00:00Z", "version": 1,
        "payload": {
            "event_id": case["approval_id"] if kind == "APPROVE" else case["observation_ids"][kind],
            "case_id": case["case_id"], "ward_id": case["ward_id"], "asof": DATE, "kind": kind,
            "fingerprint": case["fingerprint"], "action": action,
            "tools": list(case["tools"]),
        },
    }


def _push(client, headers, record):
    result = client.post("/api/v1/sync/push", headers=headers, json={"device_id": "test", "records": [record]})
    assert result.status_code == 200, result.text
    return result.json()


def test_agent_updates_plan_from_stock_and_pickup_and_deduplicates_other_devices(vhsnd_client):
    client, factory = vhsnd_client
    _seed(factory)
    worker = _headers(client, "usr_aww_3")
    other = _headers(client, "usr_aww_4")
    cases = _cases(client, worker)
    assert _cases(client, other) == {}
    assert cases[RATION]["allowed"] == ["CHECK_STOCK"]
    assert cases[WEIGH]["allowed"] == ["VERIFY_WEIGHING"]
    approval = _record(cases[RATION], action="CHECK_STOCK")
    assert _push(client, other, approval)["accepted"] == 0
    assert _push(client, worker, _record(cases[RATION], action="CLOSE"))["accepted"] == 0
    assert _push(client, worker, approval)["accepted"] == 1
    assert _push(client, worker, {**approval, "client_uuid": str(uuid4())})["accepted"] == 1
    active = _cases(client, worker)[RATION]
    assert active["status"] == "ACTIVE"
    assert len(active["history"]) == 1
    assert _push(client, worker, _record(active, "PICKUP_CONFIRMED"))["accepted"] == 0
    assert _push(client, worker, _record(active, "STOCK_AVAILABLE"))["accepted"] == 1

    changed = _cases(client, worker)[RATION]
    assert changed["status"] == "REVIEW"
    assert changed["fingerprint"] != active["fingerprint"]
    assert changed["allowed"] == ["CONTACT_FAMILY"]
    assert _push(client, worker, _record(changed, action="CONTACT_FAMILY"))["accepted"] == 1
    cursor = client.get("/api/v1/sync/pull", headers=worker).json()["server_ts"]
    pickup = _record(changed, "PICKUP_CONFIRMED")
    assert _push(client, worker, pickup)["accepted"] == 1
    assert _push(client, worker, pickup)["accepted"] == 1
    timeline = client.get("/api/v1/child/chd_vh_due", headers=worker)
    assert timeline.status_code == 200, timeline.text
    october = next(row for row in timeline.json()["thr"] if row["period"] == "2026-10")
    assert october["collected"] and october["collected_on"] == DATE and october["miss_reason"] is None
    delta = client.get("/api/v1/sync/pull", headers=worker, params={"since": cursor}).json()
    assert delta["ration_updates"] == [october]
    other_delta = client.get("/api/v1/sync/pull", headers=other, params={"since": cursor}).json()
    assert other_delta["ration_updates"] == []
    closure = _cases(client, worker)[RATION]
    assert closure["allowed"] == ["CLOSE"]
    assert _push(client, worker, _record(closure, action="CLOSE"))["accepted"] == 1
    assert _cases(client, worker)[RATION]["status"] == "CLOSED"
    with factory() as db:
        assert db.query(FollowupEvent).count() == 5
        assert db.get(Action, "act_vh_red").status == "OPEN"
        assert db.get(Thr, ("chd_vh_due", "2026-10")).collected
        assert not db.get(Thr, ("chd_vh_due", "2026-09")).collected
        risk = db.get(Risk, ("chd_vh_due", WHEN.date()))
        assert risk is not None and "SILENT_DROPOFF" not in risk.l2_flags


def test_agent_links_existing_task_and_rechecks_weighing_evidence(vhsnd_client):
    client, factory = vhsnd_client
    _seed(factory, stockout=False, existing=True)
    worker = _headers(client, "usr_aww_3")
    cases = _cases(client, worker)
    assert cases[RATION]["allowed"] == ["USE_EXISTING"]
    assert cases[RATION]["linked_action_id"] == "existing_thr"
    assert cases[RATION]["proposed_due"] == DATE
    assert _push(client, worker, _record(cases[RATION], action="USE_EXISTING"))["accepted"] == 1
    assert _push(client, worker, _record(cases[WEIGH], action="VERIFY_WEIGHING"))["accepted"] == 1
    with factory() as db:
        db.get(VhsndWeightCheck, "ses_followup").completed_by = "usr_aww_3"
        db.add(SupplyReport(report_id="new_stockout", ward_id="ward_3", month="2026-10",
                            kind="STOCKOUT", reported_by="usr_aww_3", reported_at=WHEN))
        db.commit()
    changed = _cases(client, worker)[WEIGH]
    assert changed["allowed"] == ["CLOSE"]
    assert changed["status"] == "REVIEW"
    stale = _record(cases[WEIGH], action="CLOSE")
    stale["payload"]["event_id"] = changed["approval_id"]
    assert _push(client, worker, stale)["accepted"] == 0
    assert _cases(client, worker)[RATION]["allowed"] == ["CHECK_STOCK"]
    assert _push(client, worker, _record(changed, action="CLOSE"))["accepted"] == 1
    with factory() as db:
        assert db.get(Action, "existing_thr").status == "OPEN"
        assert db.get(Measurement, "meas_vh_recent").weight_kg == 9.5


def test_model_uses_only_normalized_tool_results_and_approved_actions(vhsnd_client, monkeypatch):
    client, factory = vhsnd_client
    _seed(factory, stockout=False)
    calls = []

    def model(task, prompt, schema, validate):
        calls.append(prompt)
        assert task == "followup_agent"
        raw = {"tool": "READ_LAST_VISIT"} if len(calls) == 1 else {"action": "CONTACT_FAMILY"}
        return LLMResult(validate(raw), "test", 0, 1)

    monkeypatch.setattr(followup_agent, "llm_json", model)
    worker = _headers(client, "usr_aww_3")
    case = _cases(client, worker)[RATION]
    response = client.get("/api/v1/followups/plan", headers=worker, params={
        "asof": DATE, "case_id": RATION, "fingerprint": case["fingerprint"],
    })
    assert response.json()["action"] == "CONTACT_FAMILY"
    assert response.json()["mode"] == "AI"
    assert response.json()["tools"][0] == "READ_LAST_VISIT"
    assert "LAST_VISIT_NOTE" in calls[1]
    for private in ("Private Name", "Private household note", "chd_vh_due", "note_followup", "ward_3"):
        assert all(private not in prompt for prompt in calls)
    with factory() as db:
        assert db.query(FollowupEvent).count() == 0
