from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path
import sys

from fastapi import HTTPException
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.base import Base  # noqa: E402
from app.main import app  # noqa: E402
from app.models.core import Child, Household, Illness, Measurement, Risk, Thr, User, Village, Ward  # noqa: E402
from app.models.derived import WardMetricsWeekly  # noqa: E402
from app.services.auth import create_access_token, get_db  # noqa: E402
from app.services.cluster import compute_ewma_series, detect_ward_cluster, ewma_ucl  # noqa: E402
from app.services.cluster_agent import investigate_cluster  # noqa: E402
from app.services.llm_gateway import LLMResult  # noqa: E402


def _setup_test_db(_tmp_path: Path):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    TestSession = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    asof = date(2026, 10, 15)
    now_dt = datetime(2026, 10, 15, 6, 0, tzinfo=timezone.utc)

    with TestSession() as db:
        db.add(Village(village_id="vil_1", name="Sample Gram", block="B1", district="D1", state="UP"))
        db.add_all(
            [
                Ward(ward_id="ward_1", village_id="vil_1", ward_no=1, name="Ward 1", is_hero=False),
                Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", name_hi="वार्ड 3", is_hero=True),
            ]
        )
        db.add_all(
            [
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Sup", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW3", training_status="COMPLETED", badge_on=True),
            ]
        )
        db.add_all(
            [
                Household(household_id="hh_w1", ward_id="ward_1", wealth_q=2, migrant_flag=False),
                Household(household_id="hh_w3", ward_id="ward_3", wealth_q=2, migrant_flag=False),
            ]
        )
        # Ward 1: 25 children, 1 drift (4%) -> should NOT fire
        for i in range(25):
            cid = f"chd_w1_{i:02d}"
            db.add(Child(child_id=cid, household_id="hh_w1", ward_id="ward_1", dob=date(2024, 1, 1), sex="M", lbw=False, is_scripted=False, is_practice=False))
            db.add(Risk(child_id=cid, asof=asof, l1_class="NORMAL", l2_flags=["FLATLINE"] if i == 0 else [], p30=0.3 if i == 0 else 0.05, p60=0.3 if i == 0 else 0.05, tier="YELLOW" if i == 0 else "GREEN", action_code="ACT_1"))

        # Ward 3: 45 children, 10 drift (22.2%) -> should fire
        for i in range(45):
            cid = f"chd_w3_{i:02d}"
            is_drift = i < 10
            db.add(Child(child_id=cid, household_id="hh_w3", ward_id="ward_3", dob=date(2024, 6, 1), sex="F", lbw=False, is_scripted=False, is_practice=False))
            db.add(Measurement(meas_id=f"meas_w3_{i:02d}", child_id=cid, ward_id="ward_3", date=asof, age_days=860, weight_kg=9.3 if i % 2 == 0 else 9.7, len_ht_cm=78.2, meas_type="HEIGHT", oedema=False))
            db.add(Risk(child_id=cid, asof=asof, l1_class="NORMAL", l2_flags=["FLATLINE"] if is_drift else [], p30=0.35 if is_drift else 0.05, p60=0.45 if is_drift else 0.05, tier="YELLOW" if is_drift else "GREEN", action_code="ACT_1"))
            if i < 6:
                db.add(Thr(child_id=cid, period="2026-10", ward_id="ward_3", entitled=True, collected=False, miss_reason="STOCKOUT"))
                db.add(Illness(ill_id=f"ill_w3_{i:02d}", child_id=cid, ward_id="ward_3", start=asof, type="DIARRHOEA", severity="MILD"))

        db.add_all(
            [
                WardMetricsWeekly(ward_id="ward_1", week="2026-W40", drift_rate=0.04, drift_n=1, cluster_flag=False, thr_uptake=0.95, dq_flags={}),
                WardMetricsWeekly(ward_id="ward_3", week="2026-W40", drift_rate=0.06, drift_n=3, cluster_flag=False, thr_uptake=0.90, dq_flags={}),
            ]
        )
        db.commit()
    return engine, TestSession


def test_ewma_cluster_detection(tmp_path: Path) -> None:
    engine, TestSession = _setup_test_db(tmp_path)
    ewma = compute_ewma_series([0.05, 0.06, 0.222], lam=0.3, initial=0.05)
    assert len(ewma) == 3
    assert ewma[-1] > ewma[0]
    assert ewma_ucl(0.06, 45, lam=0.3, L=2.7) > 0.06

    with TestSession() as db:
        w1 = detect_ward_cluster(db, "ward_1", week="2026-W42")
        w3 = detect_ward_cluster(db, "ward_3", week="2026-W42")
    assert w1["cluster_flag"] is False
    assert w3["cluster_flag"] is True
    assert w3["drift_n"] == 10
    assert w3["drift_pct"] == 22.2
    engine.dispose()


def test_cluster_agent_number_grounding_and_banned_words(tmp_path: Path, monkeypatch) -> None:
    engine, TestSession = _setup_test_db(tmp_path)

    # 1. Ungrounded number ("99.9") -> must fall back to deterministic
    def fake_ungrounded(task, prompt, schema, validate):
        return LLMResult(
            out={
                "thought_hi": "done",
                "next_tool": "FINISH",
                "args": {},
                "final_brief": {
                    "hypotheses": [],
                    "bmo_draft_hi": "वार्ड 3 में 99.9% बच्चों में समस्या है।",
                },
            },
            provider="gemini",
            fallback_depth=0,
            latency_ms=10,
        )

    monkeypatch.setattr("app.services.cluster_agent.llm_json", fake_ungrounded)
    with TestSession() as db:
        res1 = investigate_cluster(db, "ward_3", week="2026-W42")
    assert res1["provider_used"] == "deterministic"
    assert "99.9" not in res1["bmo_draft_hi"]
    assert len(res1["trace"]) == 4

    # 2. Banned word ("outbreak") -> must fall back to deterministic
    def fake_banned(task, prompt, schema, validate):
        return LLMResult(
            out={
                "thought_hi": "done",
                "next_tool": "FINISH",
                "args": {},
                "final_brief": {
                    "hypotheses": [],
                    "bmo_draft_hi": "वार्ड 3 में outbreak है।",
                },
            },
            provider="groq",
            fallback_depth=0,
            latency_ms=10,
        )

    monkeypatch.setattr("app.services.cluster_agent.llm_json", fake_banned)
    with TestSession() as db:
        res2 = investigate_cluster(db, "ward_3", week="2026-W42")
    assert res2["provider_used"] == "deterministic"
    assert "outbreak" not in res2["bmo_draft_hi"].lower()

    # 3. Valid grounded 2-step trace (tool call -> FINISH with observed numbers)
    calls = {"n": 0}

    def fake_valid(task, prompt, schema, validate):
        calls["n"] += 1
        if calls["n"] == 1:
            return LLMResult(
                out={"thought_hi": "check ward", "next_tool": "ward_summary", "args": {}},
                provider="gemini",
                fallback_depth=0,
                latency_ms=12,
            )
        return LLMResult(
            out={
                "thought_hi": "finish",
                "next_tool": "FINISH",
                "args": {},
                "final_brief": {
                    "hypotheses": [{"cause": "THR_STOCKOUT", "title_hi": "10 बच्चे प्रभावित"}],
                    "bmo_draft_hi": "वार्ड 3 में 45 में से 10 (22.2%) बच्चों में संभावित क्लस्टर संकेत है।",
                    "cdpo_draft_hi": "वार्ड 3 में जांच करें।",
                    "answer_hi": "वार्ड 3 में 10 बच्चे प्रभावित हैं।",
                },
            },
            provider="gemini",
            fallback_depth=0,
            latency_ms=15,
        )

    monkeypatch.setattr("app.services.cluster_agent.llm_json", fake_valid)
    with TestSession() as db:
        res3 = investigate_cluster(db, "ward_3", week="2026-W42")
        count_before_question = calls["n"]
        private_question = investigate_cluster(db, "ward_3", week="2026-W42", question_hi="Family phone 9876543210")
    assert calls["n"] == count_before_question
    assert private_question["provider_used"] == "deterministic"
    assert res3["provider_used"] == "gemini"
    assert len(res3["trace"]) == 1
    assert res3["trace"][0]["tool"] == "ward_summary"
    engine.dispose()


def test_cluster_endpoints_rbac_and_response(tmp_path: Path, monkeypatch) -> None:
    from app.api.v1.router import (
        ask_supervisor_cluster,
        investigate_supervisor_cluster,
        list_supervisor_clusters,
    )
    from app.schemas.supervisor import ClusterAskRequest

    engine, TestSession = _setup_test_db(tmp_path)
    monkeypatch.setattr("app.services.cluster_agent.llm_json", lambda *a, **kw: None)

    with TestSession() as db:
        sup_user = db.get(User, "usr_sup_01")
        aww_user = db.get(User, "usr_aww_3")
        assert sup_user is not None and aww_user is not None

        with pytest.raises(HTTPException) as exc_info:
            investigate_supervisor_cluster("ward_3", week="2026-W42", current_user=aww_user, db=db)
        assert exc_info.value.status_code == 403

        clusters = list_supervisor_clusters(week="2026-W42", current_user=sup_user, db=db)
        assert any(item.ward_id == "ward_3" and item.cluster_flag is True for item in clusters)

        inv = investigate_supervisor_cluster("ward_3", week="2026-W42", current_user=sup_user, db=db)
        assert inv.ward_id == "ward_3"
        assert len(inv.trace) == 4
        assert len(inv.bmo_draft_hi) > 0

        ask = ask_supervisor_cluster(
            "ward_3",
            payload=ClusterAskRequest(question_hi="वार्ड 3 में जोखिम क्यों बढ़ा?"),
            week="2026-W42",
            current_user=sup_user,
            db=db,
        )
        assert "वार्ड 3 में जोखिम क्यों बढ़ा?" in ask.answer_hi

    engine.dispose()
