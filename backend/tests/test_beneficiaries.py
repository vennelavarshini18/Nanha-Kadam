"""Tests for isolated maternal beneficiaries across all 5 wards."""

from __future__ import annotations

from datetime import date

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1.router import get_ward_beneficiaries
from app.db.base import Base
import app.models  # noqa: F401
from app.models.core import Child, Household, MaternalBeneficiary, User, Village, Ward
from app.services.seed_db import seed_maternal_beneficiaries


def _make_session():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)


def test_maternal_beneficiaries_seeded_all_5_wards_and_isolated() -> None:
    TestSession = _make_session()
    with TestSession() as db:
        db.add(Village(village_id="vil_1", name="Sample", block="B1", district="D1", state="UP"))
        for w in range(1, 6):
            wid = f"ward_{w}"
            db.add(Ward(ward_id=wid, village_id="vil_1", ward_no=w, name=f"Ward {w}", is_hero=(w == 3)))
        db.add(Household(household_id="hh_w3", ward_id="ward_3", wealth_q=2, migrant_flag=False))
        db.add(
            Child(
                child_id="chd_w3_1",
                household_id="hh_w3",
                ward_id="ward_3",
                name="Aarav",
                dob=date(2025, 1, 1),
                sex="M",
                lbw=False,
                migrant_flag=False,
            )
        )
        sup = User(
            user_id="usr_sup",
            role="MUKHYA_SEVIKA",
            ward_id=None,
            name="Mukhya Sevika",
            training_status="COMPLETED",
            badge_on=True,
        )
        db.add(sup)
        db.commit()

        inserted = seed_maternal_beneficiaries(db)
        db.commit()
        assert inserted == 40
        assert db.query(Child).count() == 1

        for w in range(1, 6):
            wid = f"ward_{w}"
            res = get_ward_beneficiaries(ward_id=wid, current_user=sup, db=db)
            mats = res["maternal_beneficiaries"]
            assert len(mats) == 8
            preg = [m for m in mats if m["category"] == "PREGNANT_WOMAN"]
            lact = [m for m in mats if m["category"] == "LACTATING_MOTHER"]
            assert len(preg) == 4
            assert len(lact) == 4
            assert all(m["beneficiary_type"] == "MATERNAL" for m in mats)
            assert res["maternal_count"] == 8
            if wid == "ward_3":
                assert res["children_count"] == 1
                assert res["total_count"] == 9
