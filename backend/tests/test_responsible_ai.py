"""Responsible AI Property & Privacy Tests (Criterion 06)."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
import random
import uuid

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.router import get_supervisor_visits_summary
from app.db.base import Base
import app.models  # noqa: F401
from app.models.core import (
    Attendance,
    Child,
    Household,
    Illness,
    Measurement,
    Thr,
    User,
    Village,
    Visit,
    Ward,
)
from app.models.derived import WardMetricsWeekly
from app.services.cluster_agent import investigate_cluster
from app.services.rag import answer_poochhiye
from app.services.risk_engine import (
    _TIER_RANK,
    compute_child_risk_objects,
    evaluate_child_risk,
)
from datagen.who_zscore import MONTH_DAYS, classify_l1

_L1_TO_TIER = {"SAM": "RED", "MAM": "YELLOW", "NORMAL": "GREEN"}


def _make_memory_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)


def test_layered_authority_10000_random_inputs() -> None:
    """Property test: 10,000 randomized inputs must always satisfy final_tier >= L1_tier."""
    rng = random.Random(42)
    asof = date(2026, 10, 15)

    for i in range(10_000):
        age_days = rng.randint(10, 2100)
        age_months = age_days / MONTH_DAYS
        sex = rng.choice(["M", "F"])
        dob = asof - timedelta(days=age_days)
        zw = round(rng.uniform(-4.5, 2.0), 3)
        muac_cm = None if rng.random() < 0.35 else round(rng.uniform(9.5, 16.5), 1)
        oedema = rng.random() < 0.08
        l1 = classify_l1(zw, muac_cm, oedema, age_months)

        child = Child(
            child_id=f"chd_prop_{i}",
            household_id="hh_prop",
            ward_id="ward_3",
            name="Prop Child",
            dob=dob,
            sex=sex,
            lbw=rng.random() < 0.2,
            migrant_flag=rng.random() < 0.15,
        )

        wt_curr = round(rng.uniform(3.0, 20.0), 2)
        wt_prev = round(max(2.0, wt_curr + rng.uniform(-0.8, 0.8)), 2)
        measurements = [
            Measurement(
                meas_id=f"m_prev_{i}",
                child_id=child.child_id,
                date=asof - timedelta(days=60),
                age_days=max(1, age_days - 60),
                weight_kg=wt_prev,
                len_ht_cm=75.0,
                meas_type="LENGTH" if age_days < 731 else "HEIGHT",
                muac_cm=muac_cm,
                oedema=False,
                z_wfh=zw,
                z_wfa=zw,
                z_hfa=0.0,
                l1_class="NORMAL",
                tier="GREEN",
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime.now(timezone.utc),
                version=1,
            ),
            Measurement(
                meas_id=f"m_curr_{i}",
                child_id=child.child_id,
                date=asof,
                age_days=age_days,
                weight_kg=wt_curr,
                len_ht_cm=75.5,
                meas_type="LENGTH" if age_days < 731 else "HEIGHT",
                muac_cm=muac_cm,
                oedema=oedema,
                z_wfh=zw,
                z_wfa=zw,
                z_hfa=0.0,
                l1_class=l1,
                tier=_L1_TO_TIER[l1],
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime.now(timezone.utc),
                version=1,
            ),
        ]

        thr_rows = [
            Thr(
                thr_id=f"thr_{i}_{k}",
                child_id=child.child_id,
                period=f"2026-0{k + 7}",
                collected=rng.random() < 0.5,
                miss_reason=rng.choice([None, "STOCKOUT", "MIGRATED"]),
            )
            for k in range(rng.randint(0, 3))
        ]
        att_rows = [
            Attendance(
                attendance_id=f"att_{i}_{k}",
                child_id=child.child_id,
                date=asof - timedelta(days=k),
                present=rng.random() < 0.6,
                lethargic=rng.random() < 0.1,
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime.now(timezone.utc),
                version=1,
            )
            for k in range(rng.randint(0, 5))
        ]
        illnesses = (
            [
                Illness(
                    ill_id=f"ill_{i}",
                    child_id=child.child_id,
                    start=asof - timedelta(days=3),
                    type="DIARRHOEA",
                    severity="MODERATE",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=datetime.now(timezone.utc),
                    version=1,
                )
            ]
            if rng.random() < 0.2
            else []
        )

        risk_obj, _, _, _, _, _ = compute_child_risk_objects(
            child=child,
            measurements=measurements,
            thr_rows=thr_rows,
            closed_dates=set(),
            att_rows=att_rows,
            overdue_vaccines=rng.randint(0, 2),
            recent_illnesses=illnesses,
            asof=asof,
            vaccines_enabled=True,
            lethargy_enabled=True,
        )

        expected_l1_tier = _L1_TO_TIER[l1]
        assert _TIER_RANK[risk_obj.tier] >= _TIER_RANK[expected_l1_tier], (
            f"Layered authority violated at i={i}: l1={l1} ({expected_l1_tier}) > final={risk_obj.tier}"
        )


def test_evaluate_child_risk_db_preserves_l1_floor() -> None:
    """Verify DB-backed evaluate_child_risk() never lowers SAM (RED) or MAM (YELLOW)."""
    TestSession = _make_memory_session()
    asof = date(2026, 10, 15)
    now_dt = datetime.now(timezone.utc)

    with TestSession() as db:
        db.add(Village(village_id="vil_1", name="Sample", block="B1", district="D1", state="UP"))
        db.add(Ward(ward_id="ward_1", village_id="vil_1", ward_no=1, name="Ward 1", is_hero=False))
        db.add(Household(household_id="hh_1", ward_id="ward_1", wealth_q=4, migrant_flag=False))
        db.add_all(
            [
                Child(
                    child_id="chd_sam",
                    household_id="hh_1",
                    ward_id="ward_1",
                    name="SAM Child",
                    dob=asof - timedelta(days=500),
                    sex="F",
                    lbw=False,
                    migrant_flag=False,
                ),
                Child(
                    child_id="chd_mam",
                    household_id="hh_1",
                    ward_id="ward_1",
                    name="MAM Child",
                    dob=asof - timedelta(days=500),
                    sex="M",
                    lbw=False,
                    migrant_flag=False,
                ),
            ]
        )
        db.add_all(
            [
                Measurement(
                    meas_id="m_sam",
                    child_id="chd_sam",
                    date=asof,
                    age_days=500,
                    weight_kg=6.2,
                    len_ht_cm=78.0,
                    meas_type="LENGTH",
                    muac_cm=11.0,
                    oedema=False,
                    z_wfh=-3.4,
                    z_wfa=-3.0,
                    z_hfa=-1.0,
                    l1_class="SAM",
                    tier="RED",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_dt,
                    version=1,
                ),
                Measurement(
                    meas_id="m_mam",
                    child_id="chd_mam",
                    date=asof,
                    age_days=500,
                    weight_kg=7.6,
                    len_ht_cm=78.0,
                    meas_type="LENGTH",
                    muac_cm=12.1,
                    oedema=False,
                    z_wfh=-2.3,
                    z_wfa=-2.0,
                    z_hfa=-0.8,
                    l1_class="MAM",
                    tier="YELLOW",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_dt,
                    version=1,
                ),
            ]
        )
        db.commit()

        risk_sam, _ = evaluate_child_risk(db, "chd_sam", asof=asof, persist=True)
        risk_mam, _ = evaluate_child_risk(db, "chd_mam", asof=asof, persist=True)
        assert risk_sam.tier == "RED"
        assert _TIER_RANK[risk_mam.tier] >= _TIER_RANK["YELLOW"]


def test_zero_aadhaar_or_photo_fields_in_schema() -> None:
    """Privacy scan: zero Aadhaar, photo, or biometric columns exist in any ORM table."""
    forbidden_tokens = ("aadhaar", "aadhar", "photo", "image", "face", "biometric")
    for table_name, table in Base.metadata.tables.items():
        for col_name in table.columns.keys():
            lower_col = col_name.lower()
            assert not any(tok in lower_col for tok in forbidden_tokens), (
                f"Forbidden PII column {col_name} found in table {table_name}"
            )


def test_zero_child_names_in_llm_prompts(monkeypatch) -> None:
    """Privacy scan: cluster_agent and poochhiye RAG prompts never include child names."""
    TestSession = _make_memory_session()
    asof = date(2026, 10, 15)
    secret_name = "SECRET_CHILD_AARAV_991"

    captured_prompts: list[str] = []

    def _fake_llm_json(task, prompt, schema, validate):
        captured_prompts.append(str(prompt))
        return None

    import app.services.cluster_agent as cluster_mod
    import app.services.llm_gateway as gw_mod

    monkeypatch.setattr(cluster_mod, "llm_json", _fake_llm_json)
    monkeypatch.setattr(gw_mod, "llm_json", _fake_llm_json)

    with TestSession() as db:
        db.add(Village(village_id="vil_1", name="Sample", block="B1", district="D1", state="UP"))
        db.add(Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True))
        db.add(Household(household_id="hh_3", ward_id="ward_3", wealth_q=2, migrant_flag=False))
        db.add(
            Child(
                child_id="chd_secret_1",
                household_id="hh_3",
                ward_id="ward_3",
                name=secret_name,
                name_hi=secret_name,
                dob=asof - timedelta(days=400),
                sex="M",
                lbw=False,
                migrant_flag=False,
            )
        )
        db.add(
            WardMetricsWeekly(
                ward_id="ward_3",
                week="2026-W42",
                drift_n=4,
                drift_rate=0.266,
                cluster_flag=True,
                thr_uptake=0.72,
                dq_flags={},
            )
        )
        db.commit()

        investigate_cluster(db, ward_id="ward_3", week="2026-W42")
        answer_poochhiye("क्या दस्त में ORS देना चाहिए?")

    for prompt in captured_prompts:
        assert secret_name not in prompt


def test_zero_raw_lat_lng_in_supervisor_visits_summary() -> None:
    """Privacy scan: /supervisor/visits/summary strips raw lat/lng coordinates."""
    TestSession = _make_memory_session()
    now_dt = datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc)

    with TestSession() as db:
        db.add(Village(village_id="vil_1", name="Sample", block="B1", district="D1", state="UP"))
        db.add(Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True, aww_user_id="usr_aww_3"))
        sup = User(
            user_id="usr_sup_01",
            role="MUKHYA_SEVIKA",
            ward_id=None,
            name="Mukhya Sevika",
            training_status="COMPLETED",
            badge_on=True,
        )
        db.add(sup)
        db.add(Household(household_id="hh_3", ward_id="ward_3", wealth_q=2, migrant_flag=False))
        db.add(
            Child(
                child_id="chd_v1",
                household_id="hh_3",
                ward_id="ward_3",
                name="Vihan",
                dob=date(2025, 8, 1),
                sex="M",
                lbw=False,
                migrant_flag=False,
            )
        )
        db.add(
            Visit(
                visit_id="vis_priv_1",
                child_id="chd_v1",
                ward_id="ward_3",
                user_id="usr_aww_3",
                planned=date(2026, 10, 15),
                actual=date(2026, 10, 15),
                type="HOME_VISIT",
                lat=26.8467,
                lng=80.9462,
                dist_m=18.5,
                dist_bucket="VERIFIED",
                accuracy_m=12.0,
                gps_status="VERIFIED",
                outcome="ACTION_DONE",
                client_uuid=str(uuid.uuid4()),
                updated_at=now_dt,
                version=1,
            )
        )
        db.commit()

        summary = get_supervisor_visits_summary(ward_id="ward_3", current_user=sup, db=db)
        serialized = json.dumps(summary.model_dump())
        assert '"lat"' not in serialized
        assert '"lng"' not in serialized
        assert "26.8467" not in serialized
        assert "80.9462" not in serialized
