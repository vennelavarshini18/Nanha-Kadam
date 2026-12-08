"""Load /data/synth/village/*.parquet into SQLAlchemy DB and populate derived clinical/ward tables."""

from __future__ import annotations

import json
import math
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Optional, Any

import pyarrow.parquet as pq
from sqlalchemy import Date, DateTime
from sqlalchemy.orm import Session

from app.db.base import Base
from app.models.core import (
    Action,
    Alert,
    AshaNote,
    Attendance,
    CentreDay,
    Child,
    Facility,
    Household,
    Illness,
    Immunisation,
    Measurement,
    Referral,
    Risk,
    Thr,
    ThrStock,
    TrainingProgress,
    User,
    Village,
    Visit,
    Ward,
)
from app.models.derived import WardMetricsWeekly, WorkerImpactMonthly
from app.models.hero import RiskSnapshotWeekly
from app.models.schema_meta import SchemaMeta
from app.services.risk_engine import _iso_week_str, compute_child_risk_objects

PROJECT_ROOT = Path(__file__).resolve().parents[3]
VILLAGE_DIR = PROJECT_ROOT / "data" / "synth" / "village"
DEMO_BUNDLE = PROJECT_ROOT / "frontend" / "public" / "seeds" / "supervisor_sector.json"


def _read_parquet_rows(name: str) -> list[dict[str, Any]]:
    path = VILLAGE_DIR / f"{name}.parquet"
    if not path.exists():
        return []
    table = pq.read_table(path)
    cols = table.column_names
    py_cols = {c: table[c].to_pylist() for c in cols}
    rows: list[dict[str, Any]] = []
    for i in range(table.num_rows):
        row = {c: py_cols[c][i] for c in cols}
        rows.append(row)
    return rows


def _parse_date(val: Any) -> Optional[date]:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return None
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    return date.fromisoformat(str(val)[:10])


def _parse_dt(val: Any) -> Optional[datetime]:
    if val is None or (isinstance(val, float) and math.isnan(val)):
        return None
    if isinstance(val, datetime):
        return val
    s = str(val).replace("Z", "+00:00")
    return datetime.fromisoformat(s)


def _sync_fields(table: str, key: str, ts: Optional[datetime] = None) -> dict[str, Any]:
    return {
        "client_uuid": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"nanha-kadam:{table}:{key}")),
        "updated_at": ts or datetime(2026, 10, 15, tzinfo=timezone.utc),
        "version": 1,
        "deleted_at": None,
    }


def compute_derived_tables(db: Session, asof: date) -> dict[str, int]:
    """Populate risk, risk_reasons, risk_snapshot_weekly, alerts, actions, ward_metrics_weekly, worker_impact_monthly."""
    children = db.query(Child).filter(Child.deleted_at.is_(None)).all()
    cutoff_30 = asof - timedelta(days=30)

    # Bulk prefetch in 6 queries (fast even on remote PostgreSQL)
    meas_by: dict[str, list[Measurement]] = {}
    for m in (
        db.query(Measurement)
        .filter(Measurement.deleted_at.is_(None), Measurement.date <= asof)
        .order_by(Measurement.date.asc())
        .all()
    ):
        meas_by.setdefault(m.child_id, []).append(m)

    thr_by: dict[str, list[Thr]] = {}
    for tr in db.query(Thr).order_by(Thr.period.asc()).all():
        thr_by.setdefault(tr.child_id, []).append(tr)

    closed_by_ward: dict[str, set[date]] = {}
    for cd in db.query(CentreDay).filter(CentreDay.open.is_(False)).all():
        closed_by_ward.setdefault(cd.ward_id, set()).add(cd.date)

    att_by: dict[str, list[Attendance]] = {}
    for a in db.query(Attendance).filter(Attendance.deleted_at.is_(None), Attendance.date <= asof).all():
        att_by.setdefault(a.child_id, []).append(a)

    overdue_by: dict[str, int] = {}
    for imm in db.query(Immunisation).filter(
        Immunisation.deleted_at.is_(None), Immunisation.status == "OVERDUE",
        (Immunisation.due <= asof) | Immunisation.due.is_(None),
        (Immunisation.given <= asof) | Immunisation.given.is_(None),
    ).all():
        overdue_by[imm.child_id] = overdue_by.get(imm.child_id, 0) + 1

    ill_by: dict[str, list[Illness]] = {}
    for ill in (
        db.query(Illness)
        .filter(Illness.deleted_at.is_(None), Illness.start >= cutoff_30, Illness.start <= asof)
        .all()
    ):
        ill_by.setdefault(ill.child_id, []).append(ill)

    risk_objs: list[Risk] = []
    reason_objs: list[RiskReason] = []
    snap_objs: list[RiskSnapshotWeekly] = []
    alert_objs: list[Alert] = []
    action_objs: list[Action] = []
    latest_by_ward: dict[str, list[Measurement]] = {}

    for ch in children:
        r_obj, rsn_list, s_obj, al_obj, ac_obj, latest_m = compute_child_risk_objects(
            child=ch,
            measurements=meas_by.get(ch.child_id, []),
            thr_rows=thr_by.get(ch.child_id, []),
            closed_dates=closed_by_ward.get(ch.ward_id, set()),
            att_rows=att_by.get(ch.child_id, []),
            overdue_vaccines=overdue_by.get(ch.child_id, 0),
            recent_illnesses=ill_by.get(ch.child_id, []),
            asof=asof,
        )
        risk_objs.append(r_obj)
        reason_objs.extend(rsn_list)
        snap_objs.append(s_obj)
        if al_obj is not None:
            alert_objs.append(al_obj)
        if ac_obj is not None:
            action_objs.append(ac_obj)
        if latest_m is not None and not ch.is_scripted and not ch.is_practice and latest_m.month_idx == 11:
            latest_by_ward.setdefault(ch.ward_id, []).append(latest_m)

    db.add_all(risk_objs)
    db.add_all(reason_objs)
    db.add_all(snap_objs)
    db.add_all(alert_objs)
    db.add_all(action_objs)
    db.flush()

    week_str = _iso_week_str(asof)
    month_str = asof.strftime("%Y-%m")

    wards = db.query(Ward).all()
    for w in wards:
        non_scripted_n = sum(
            1 for c in children if c.ward_id == w.ward_id and not c.is_scripted and not c.is_practice
        )
        n_total = max(1, non_scripted_n)
        latest_meas = latest_by_ward.get(w.ward_id, [])
        drift_n = sum(1 for m in latest_meas if m.tier == "YELLOW" and m.l1_class == "NORMAL")
        drift_rate = round(drift_n / n_total, 4)
        cluster_flag = (drift_rate > 0.15) and (drift_n >= 5)

        w_thr = [tr for cid_rows in thr_by.values() for tr in cid_rows if tr.ward_id == w.ward_id and tr.month_idx == 11]
        thr_uptake = round(sum(1 for t in w_thr if t.collected) / max(1, len(w_thr)), 4)
        dq_flags = {"errors": 1 if w.ward_no == 3 else (15 if w.ward_no == 5 else 0)}

        db.merge(
            WardMetricsWeekly(
                ward_id=w.ward_id,
                week=week_str,
                drift_rate=drift_rate,
                drift_n=drift_n,
                cluster_flag=cluster_flag,
                thr_uptake=thr_uptake,
                dq_flags=dq_flags,
            )
        )

    awws = db.query(User).filter(User.role == "AWW").all()
    for u in awws:
        y2g = 4 if u.ward_id == "ward_3" else 1
        on_time = len(action_objs) if u.ward_id == "ward_3" else 2
        db.merge(
            WorkerImpactMonthly(
                user_id=u.user_id,
                month=month_str,
                yellow_to_green=y2g,
                on_time_actions=on_time,
            )
        )

    db.commit()
    return {
        "risk": len(risk_objs),
        "alerts": len(alert_objs),
        "actions": len(action_objs),
        "ward_metrics_weekly": len(wards),
    }


def _load_demo_bundle(db: Session) -> None:
    tables = json.loads(DEMO_BUNDLE.read_text(encoding="utf-8"))["tables"]
    derived_tables = {"actions", "alerts", "risk", "risk_reasons"}
    for table in Base.metadata.sorted_tables:
        rows = tables.get(table.name)
        if not rows or table.name in derived_tables:
            continue
        if table.name == "immunisation":
            # Match IndexedDB bulkPut when the bundle repeats a child and vaccine.
            rows = list({(row["child_id"], row["vaccine"]): row for row in rows}.values())
        columns = [column for column in table.columns if any(column.name in row for row in rows)]
        values = []
        for row in rows:
            record = {}
            for column in columns:
                value = row.get(column.name)
                if isinstance(column.type, DateTime):
                    value = _parse_dt(value)
                elif isinstance(column.type, Date):
                    value = _parse_date(value)
                record[column.name] = value
            values.append(record)
        db.execute(table.insert(), values)


def seed_database_from_village(
    db: Session,
    asof: date = date(2026, 10, 15),
    reset: bool = False,
    *,
    demo_bundle: bool = False,
) -> dict[str, int]:
    """Seed the research parquet cohort or the shipped PWA demo bundle."""
    if reset:
        for table in reversed(Base.metadata.sorted_tables):
            db.execute(table.delete())
        db.flush()
    elif db.query(Village).count() > 0:
        return {"already_seeded": 1}

    db.merge(
        SchemaMeta(
            key="schema_version",
            value="0.1.0",
            applied_at=datetime.now(timezone.utc),
        )
    )

    if demo_bundle:
        _load_demo_bundle(db)
        derived_counts = compute_derived_tables(db, asof)
        return {"children": db.query(Child).count(), **derived_counts}

    for r in _read_parquet_rows("village"):
        db.add(Village(**r))
    db.flush()
    for r in _read_parquet_rows("ward"):
        db.add(Ward(**r))
    db.flush()
    for r in _read_parquet_rows("users"):
        role = "MUKHYA_SEVIKA" if r["role"] == "SUPERVISOR" else r["role"]
        db.add(
            User(
                user_id=r["user_id"],
                role=role,
                ward_id=r.get("ward_id"),
                name=r["name"],
                name_hi=r.get("name_hi"),
                training_status=r["training_status"],
                badge_on=bool(r.get("abhyas_completed")),
                abhyas_completed=r.get("abhyas_completed"),
                phone_masked=r.get("phone_masked"),
            )
        )
    db.flush()
    for r in _read_parquet_rows("facility"):
        db.add(
            Facility(
                facility_id=r["facility_id"],
                type=r.get("facility_type", "AWC"),
                name=r["name"],
                name_hi=r.get("name_hi"),
                ward_id=r.get("ward_id"),
                village_id=r.get("village_id"),
                capacity_beds=r.get("capacity_beds"),
            )
        )
    for r in _read_parquet_rows("households"):
        db.add(
            Household(
                household_id=r["household_id"],
                ward_id=r["ward_id"],
                wealth_q=int(r.get("wealth_quintile", 3)),
                migrant_flag=bool(r.get("migrant_season", False)),
                head_name=r.get("head_name"),
                head_name_hi=r.get("head_name_hi"),
                bpl_card=r.get("bpl_card"),
                created_at=_parse_dt(r.get("created_at")),
            )
        )
    db.flush()
    for r in _read_parquet_rows("children"):
        db.add(
            Child(
                child_id=r["child_id"],
                household_id=r["household_id"],
                ward_id=r["ward_id"],
                name=r.get("name"),
                name_hi=r.get("name_hi"),
                dob=_parse_date(r["dob"]),
                sex=r["sex"],
                lbw=bool(r.get("lbw", False)),
                migrant_flag=r.get("migrant_flag"),
                is_scripted=bool(r.get("is_scripted", False)),
                is_practice=bool(r.get("is_practice", False)),
                enrolled_at=_parse_dt(r.get("enrolled_at")),
                status=r.get("status"),
                **_sync_fields("children", r["child_id"], _parse_dt(r.get("enrolled_at"))),
            )
        )
    db.flush()
    for r in _read_parquet_rows("centre_day"):
        db.add(
            CentreDay(
                ward_id=r["ward_id"],
                date=_parse_date(r["date"]),
                centre_day_id=r.get("centre_day_id"),
                open=bool(r["open"]),
                closed_reason=r.get("close_reason"),
            )
        )
    for r in _read_parquet_rows("measurements"):
        m_dt = _parse_dt(r.get("measured_at"))
        m_d = _parse_date(r.get("measured_at")) or asof
        muac = r.get("muac_cm")
        if isinstance(muac, float) and math.isnan(muac):
            muac = None
        zmu = r.get("z_muac")
        if isinstance(zmu, float) and math.isnan(zmu):
            zmu = None
        db.add(
            Measurement(
                meas_id=r["meas_id"],
                child_id=r["child_id"],
                ward_id=r.get("ward_id"),
                month_idx=r.get("month_idx"),
                date=m_d,
                measured_at=m_dt,
                age_days=int(r["age_days"]),
                age_months=r.get("age_months"),
                weight_kg=float(r["weight_kg"]),
                len_ht_cm=float(r["len_ht_cm"]),
                meas_type=r["meas_type"],
                muac_cm=muac,
                oedema=bool(r.get("oedema", False)),
                z_wfh=r.get("z_wfh"),
                z_wfa=r.get("z_wfa"),
                z_hfa=r.get("z_hfa"),
                z_muac=zmu,
                l1_class=r.get("l1_class"),
                tier=r.get("tier"),
                is_scripted=bool(r.get("is_scripted", False)),
                is_practice=bool(r.get("is_practice", False)),
                **_sync_fields("measurements", r["meas_id"], m_dt),
            )
        )
    for r in _read_parquet_rows("attendance"):
        d = _parse_date(r["date"])
        db.add(
            Attendance(
                child_id=r["child_id"],
                date=d,
                attendance_id=r.get("attendance_id"),
                ward_id=r.get("ward_id"),
                centre_day_id=r.get("centre_day_id"),
                present=bool(r["present"]),
                hcm_taken=bool(r.get("hcm_served", False)),
                lethargic=False,
                **_sync_fields("attendance", f"{r['child_id']}:{r['date']}"),
            )
        )
    for r in _read_parquet_rows("thr"):
        d = _parse_date(r.get("distribution_date"))
        dist = bool(r.get("distributed", False))
        db.add(
            Thr(
                child_id=r["child_id"],
                period=str(r.get("distribution_date", "2026-10"))[:7],
                thr_id=r.get("thr_id"),
                ward_id=r.get("ward_id"),
                month_idx=r.get("month_idx"),
                entitled=True,
                collected=dist,
                collected_on=d if dist else None,
                packets_given=r.get("packets_given"),
                miss_reason=r.get("miss_reason"),
            )
        )
    for r in _read_parquet_rows("thr_stock"):
        db.add(
            ThrStock(
                ward_id=r["ward_id"],
                month=str(r.get("date", "2026-10"))[:7],
                stock_id=r.get("stock_id"),
                month_idx=r.get("month_idx"),
                opening_packets=r.get("opening_packets"),
                received=int(r.get("received_packets", 0)),
                issued=int(r.get("distributed_packets", 0)),
                closing_packets=r.get("closing_packets"),
                stockout_days=30 if r.get("stockout_flag") else 0,
                stockout_flag=r.get("stockout_flag"),
            )
        )
    for r in _read_parquet_rows("illness"):
        st = _parse_date(r["onset_date"])
        db.add(
            Illness(
                ill_id=r["illness_id"],
                child_id=r["child_id"],
                ward_id=r.get("ward_id"),
                month_idx=r.get("month_idx"),
                start=st,
                duration_days=r.get("duration_days"),
                type=r["illness_type"],
                severity=r["severity"],
                treated=r.get("treated"),
                **_sync_fields("illness", r["illness_id"]),
            )
        )
    for r in _read_parquet_rows("immunisation"):
        db.add(
            Immunisation(
                child_id=r["child_id"],
                vaccine=r["dose_code"],
                imm_id=r.get("imm_id"),
                ward_id=r.get("ward_id"),
                dose_name=r.get("dose_name"),
                due_age_months=r.get("due_age_months"),
                due=_parse_date(r["due_date"]),
                given=_parse_date(r.get("given_date")),
                status=r["status"],
                **_sync_fields("immunisation", f"{r['child_id']}:{r['dose_code']}"),
            )
        )
    for r in _read_parquet_rows("visits"):
        vd = _parse_date(r["visit_date"])
        db.add(
            Visit(
                visit_id=r["visit_id"],
                child_id=r["child_id"],
                ward_id=r.get("ward_id"),
                user_id=r.get("user_id"),
                planned=vd,
                actual=vd,
                type=r["visit_type"],
                outcome=r.get("outcome"),
                **_sync_fields("visits", r["visit_id"]),
            )
        )
    for r in _read_parquet_rows("asha_notes"):
        dt = _parse_dt(r["created_at"])
        db.add(
            AshaNote(
                note_id=r["note_id"],
                child_id=r["child_id"],
                ward_id=r.get("ward_id"),
                date=dt.date() if dt else asof,
                author=r["author_user_id"],
                note_type=r.get("note_type"),
                text_hi=r["note_text_hi"],
                **_sync_fields("asha_notes", r["note_id"], dt),
            )
        )
    for r in _read_parquet_rows("referrals"):
        dt = _parse_dt(r["referred_at"])
        status_map = {"OPEN": "SENT", "CLOSED": "DISCHARGED"}
        db.add(
            Referral(
                ref_id=r["referral_id"],
                child_id=r["child_id"],
                ward_id=r.get("ward_id"),
                facility_id=r.get("facility_id"),
                created=dt or datetime.now(timezone.utc),
                criteria=r["reason_code"],
                status=status_map.get(r["status"], r["status"]),
                **_sync_fields("referrals", r["referral_id"], dt),
            )
        )
    for r in _read_parquet_rows("training_progress"):
        db.add(
            TrainingProgress(
                user_id=r["user_id"],
                module=r["module_code"],
                attempt=1,
                training_id=r.get("training_id"),
                ward_id=r.get("ward_id"),
                module_name=r.get("module_name"),
                status=r.get("status"),
                score=float(r.get("score_pct", 0.0)),
                completed_on=_parse_dt(r.get("completed_at")),
            )
        )

    db.flush()
    seed_maternal_beneficiaries(db)
    derived_counts = compute_derived_tables(db, asof)
    return {"children": db.query(Child).count(), **derived_counts}


_MATERNAL_TEMPLATES: dict[str, list[dict[str, str]]] = {
    "ward_1": [
        {"category": "PREGNANT_WOMAN", "name": "Sunita Devi", "name_hi": "सुनीता देवी", "label_en": "7 mo pregnant · 3rd Trimester", "label_hi": "7 माह गर्भवती · तीसरी तिमाही", "tier": "RED", "reason_en": "High-risk anaemia check & THR due", "reason_hi": "उच्च जोखिम एनीमिया जांच व THR बाकी", "anc_pnc_status": "ANC-3 Pending", "thr_status": "Due this week"},
        {"category": "PREGNANT_WOMAN", "name": "Rekha Verma", "name_hi": "रेखा वर्मा", "label_en": "5 mo pregnant · 2nd Trimester", "label_hi": "5 माह गर्भवती · दूसरी तिमाही", "tier": "YELLOW", "reason_en": "Missed IFA tablet refill & weight check", "reason_hi": "आयरन गोली और वजन जांच बाकी", "anc_pnc_status": "ANC-2 Due", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Kavita Yadav", "name_hi": "कविता यादव", "label_en": "8 mo pregnant · 3rd Trimester", "label_hi": "8 माह गर्भवती · तीसरी तिमाही", "tier": "GREEN", "reason_en": "ANC checkup & IFA tablets on track", "reason_hi": "ANC जांच और IFA गोलियां नियमित", "anc_pnc_status": "ANC-3 Completed", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Pooja Patel", "name_hi": "पूजा पटेल", "label_en": "4 mo pregnant · 2nd Trimester", "label_hi": "4 माह गर्भवती · दूसरी तिमाही", "tier": "GREEN", "reason_en": "Routine ANC & maternal nutrition counselled", "reason_hi": "नियमित ANC व पोषण परामर्श पूर्ण", "anc_pnc_status": "ANC-1 Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Anjali Sharma", "name_hi": "अंजली शर्मा", "label_en": "2 mo postpartum", "label_hi": "प्रसव के 2 माह बाद", "tier": "RED", "reason_en": "Missed postpartum THR pickup & PNC review", "reason_hi": "प्रसवोत्तर THR व PNC जांच बाकी", "anc_pnc_status": "PNC Review Due", "thr_status": "Missed 1 cycle"},
        {"category": "LACTATING_MOTHER", "name": "Meera Gupta", "name_hi": "मीरा गुप्ता", "label_en": "4 mo postpartum", "label_hi": "प्रसव के 4 माह बाद", "tier": "YELLOW", "reason_en": "Low maternal dietary diversity — counselled", "reason_hi": "मातृ आहार विविधता कम — परामर्श आवश्यक", "anc_pnc_status": "PNC Completed", "thr_status": "Due"},
        {"category": "LACTATING_MOTHER", "name": "Geeta Tiwari", "name_hi": "गीता तिवारी", "label_en": "1 mo postpartum", "label_hi": "प्रसव के 1 माह बाद", "tier": "GREEN", "reason_en": "Exclusive breastfeeding & PNC counselled", "reason_hi": "केवल स्तनपान व PNC परामर्श पूर्ण", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Savita Singh", "name_hi": "सविता सिंह", "label_en": "5 mo postpartum", "label_hi": "प्रसव के 5 माह बाद", "tier": "GREEN", "reason_en": "THR collected & complementary feeding prep", "reason_hi": "THR प्राप्त व पूरक आहार तैयारी", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
    ],
    "ward_2": [
        {"category": "PREGNANT_WOMAN", "name": "Mamta Devi", "name_hi": "ममता देवी", "label_en": "8 mo pregnant · 3rd Trimester", "label_hi": "8 माह गर्भवती · तीसरी तिमाही", "tier": "RED", "reason_en": "High-risk blood pressure follow-up due", "reason_hi": "उच्च रक्तचाप फॉलो-अप जांच बाकी", "anc_pnc_status": "ANC-4 Urgent", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Neha Maurya", "name_hi": "नेहा मौर्या", "label_en": "6 mo pregnant · 2nd Trimester", "label_hi": "6 माह गर्भवती · दूसरी तिमाही", "tier": "YELLOW", "reason_en": "THR pickup pending & Hb check due", "reason_hi": "THR वितरण व हीमोग्लोबिन जांच बाकी", "anc_pnc_status": "ANC-2 Due", "thr_status": "Pending"},
        {"category": "PREGNANT_WOMAN", "name": "Ritu Kumari", "name_hi": "रीतु कुमारी", "label_en": "3 mo pregnant · 1st Trimester", "label_hi": "3 माह गर्भवती · पहली तिमाही", "tier": "GREEN", "reason_en": "Early registration & folic acid active", "reason_hi": "प्रारंभिक पंजीकरण व फोलिक एसिड चालू", "anc_pnc_status": "ANC-1 Completed", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Shobha Devi", "name_hi": "शोभा देवी", "label_en": "7 mo pregnant · 3rd Trimester", "label_hi": "7 माह गर्भवती · तीसरी तिमाही", "tier": "GREEN", "reason_en": "ANC checkup & IFA tablets on track", "reason_hi": "ANC जांच व आयरन गोलियां नियमित", "anc_pnc_status": "ANC-3 Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Kiran Chauhan", "name_hi": "किरण चौहान", "label_en": "1 mo postpartum", "label_hi": "प्रसव के 1 माह बाद", "tier": "RED", "reason_en": "Postpartum fever check & home visit due", "reason_hi": "प्रसवोत्तर बुखार जांच व गृह भेंट बाकी", "anc_pnc_status": "PNC Urgent", "thr_status": "Pending"},
        {"category": "LACTATING_MOTHER", "name": "Poonam Nishad", "name_hi": "पूनम निषाद", "label_en": "3 mo postpartum", "label_hi": "प्रसव के 3 माह बाद", "tier": "YELLOW", "reason_en": "Missed postpartum THR pickup", "reason_hi": "प्रसवोत्तर THR वितरण छूट गया", "anc_pnc_status": "PNC Completed", "thr_status": "Missed 1 cycle"},
        {"category": "LACTATING_MOTHER", "name": "Suman Pal", "name_hi": "सुमन पाल", "label_en": "2 mo postpartum", "label_hi": "प्रसव के 2 माह बाद", "tier": "GREEN", "reason_en": "Exclusive breastfeeding & PNC counselled", "reason_hi": "केवल स्तनपान व PNC परामर्श पूर्ण", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Asha Rawat", "name_hi": "आशा रावत", "label_en": "5 mo postpartum", "label_hi": "प्रसव के 5 माह बाद", "tier": "GREEN", "reason_en": "THR collected & maternal diet on track", "reason_hi": "THR प्राप्त व मातृ आहार नियमित", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
    ],
    "ward_3": [
        {"category": "PREGNANT_WOMAN", "name": "Sunita Devi", "name_hi": "सुनीता देवी", "label_en": "7 mo pregnant · 3rd Trimester", "label_hi": "7 माह गर्भवती · तीसरी तिमाही", "tier": "RED", "reason_en": "High-risk anaemia check & THR due", "reason_hi": "उच्च जोखिम एनीमिया जांच व THR बाकी", "anc_pnc_status": "ANC-3 Urgent", "thr_status": "Due"},
        {"category": "PREGNANT_WOMAN", "name": "Rekha Verma", "name_hi": "रेखा वर्मा", "label_en": "6 mo pregnant · 2nd Trimester", "label_hi": "6 माह गर्भवती · दूसरी तिमाही", "tier": "YELLOW", "reason_en": "Low gestational weight gain — follow-up", "reason_hi": "गर्भावस्था में कम वजन वृद्धि — फॉलो-अप", "anc_pnc_status": "ANC-2 Due", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Kavita Yadav", "name_hi": "कविता यादव", "label_en": "5 mo pregnant · 2nd Trimester", "label_hi": "5 माह गर्भवती · दूसरी तिमाही", "tier": "GREEN", "reason_en": "ANC checkup & IFA tablets on track", "reason_hi": "ANC जांच और IFA गोलियां नियमित", "anc_pnc_status": "ANC-2 Completed", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Pooja Patel", "name_hi": "पूजा पटेल", "label_en": "8 mo pregnant · 3rd Trimester", "label_hi": "8 माह गर्भवती · तीसरी तिमाही", "tier": "GREEN", "reason_en": "Birth preparedness & THR on track", "reason_hi": "प्रसव तैयारी व THR नियमित", "anc_pnc_status": "ANC-3 Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Anjali Sharma", "name_hi": "अंजली शर्मा", "label_en": "2 mo postpartum", "label_hi": "प्रसव के 2 माह बाद", "tier": "RED", "reason_en": "Missed postpartum THR pickup", "reason_hi": "प्रसवोत्तर THR वितरण छूट गया", "anc_pnc_status": "PNC Review Due", "thr_status": "Missed 1 cycle"},
        {"category": "LACTATING_MOTHER", "name": "Meera Gupta", "name_hi": "मीरा गुप्ता", "label_en": "4 mo postpartum", "label_hi": "प्रसव के 4 माह बाद", "tier": "YELLOW", "reason_en": "Breastfeeding latch support follow-up", "reason_hi": "स्तनपान सहायता फॉलो-अप बाकी", "anc_pnc_status": "PNC Follow-up", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Radha Dubey", "name_hi": "राधा दुबे", "label_en": "1 mo postpartum", "label_hi": "प्रसव के 1 माह बाद", "tier": "GREEN", "reason_en": "Exclusive breastfeeding & PNC counselled", "reason_hi": "केवल स्तनपान व PNC परामर्श पूर्ण", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Usha Verma", "name_hi": "उषा वर्मा", "label_en": "5 mo postpartum", "label_hi": "प्रसव के 5 माह बाद", "tier": "GREEN", "reason_en": "THR collected & complementary feeding prep", "reason_hi": "THR प्राप्त व पूरक आहार तैयारी", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
    ],
    "ward_4": [
        {"category": "PREGNANT_WOMAN", "name": "Babita Devi", "name_hi": "बबीता देवी", "label_en": "8 mo pregnant · 3rd Trimester", "label_hi": "8 माह गर्भवती · तीसरी तिमाही", "tier": "RED", "reason_en": "High-risk anaemia check & THR due", "reason_hi": "उच्च जोखिम एनीमिया जांच व THR बाकी", "anc_pnc_status": "ANC-3 Urgent", "thr_status": "Pending"},
        {"category": "PREGNANT_WOMAN", "name": "Seema Prajapati", "name_hi": "सीमा प्रजापति", "label_en": "5 mo pregnant · 2nd Trimester", "label_hi": "5 माह गर्भवती · दूसरी तिमाही", "tier": "YELLOW", "reason_en": "ANC weight check & IFA refill due", "reason_hi": "ANC वजन जांच व आयरन गोली बाकी", "anc_pnc_status": "ANC-2 Due", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Lata Kumari", "name_hi": "लता कुमारी", "label_en": "4 mo pregnant · 2nd Trimester", "label_hi": "4 माह गर्भवती · दूसरी तिमाही", "tier": "GREEN", "reason_en": "ANC checkup & IFA tablets on track", "reason_hi": "ANC जांच और IFA गोलियां नियमित", "anc_pnc_status": "ANC-1 Completed", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Nisha Gautam", "name_hi": "निशा गौतम", "label_en": "6 mo pregnant · 2nd Trimester", "label_hi": "6 माह गर्भवती · दूसरी तिमाही", "tier": "GREEN", "reason_en": "Routine ANC & nutrition counselled", "reason_hi": "नियमित ANC व पोषण परामर्श पूर्ण", "anc_pnc_status": "ANC-2 Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Priyanka Bharti", "name_hi": "प्रियंका भारती", "label_en": "2 mo postpartum", "label_hi": "प्रसव के 2 माह बाद", "tier": "RED", "reason_en": "Missed postpartum THR pickup & PNC", "reason_hi": "प्रसवोत्तर THR व PNC जांच बाकी", "anc_pnc_status": "PNC Review Due", "thr_status": "Missed 1 cycle"},
        {"category": "LACTATING_MOTHER", "name": "Archana Devi", "name_hi": "अर्चना देवी", "label_en": "3 mo postpartum", "label_hi": "प्रसव के 3 माह बाद", "tier": "YELLOW", "reason_en": "Maternal iron & calcium follow-up due", "reason_hi": "आयरन व कैल्शियम फॉलो-अप बाकी", "anc_pnc_status": "PNC Follow-up", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Kajal Sonkar", "name_hi": "काजल सोनकर", "label_en": "1 mo postpartum", "label_hi": "प्रसव के 1 माह बाद", "tier": "GREEN", "reason_en": "Exclusive breastfeeding & PNC counselled", "reason_hi": "केवल स्तनपान व PNC परामर्श पूर्ण", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Vandana Rai", "name_hi": "वंदना राय", "label_en": "5 mo postpartum", "label_hi": "प्रसव के 5 माह बाद", "tier": "GREEN", "reason_en": "THR collected & maternal diet on track", "reason_hi": "THR प्राप्त व मातृ आहार नियमित", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
    ],
    "ward_5": [
        {"category": "PREGNANT_WOMAN", "name": "Sangeeta Devi", "name_hi": "संगीता देवी", "label_en": "7 mo pregnant · 3rd Trimester", "label_hi": "7 माह गर्भवती · तीसरी तिमाही", "tier": "RED", "reason_en": "High-risk anaemia check & THR due", "reason_hi": "उच्च जोखिम एनीमिया जांच व THR बाकी", "anc_pnc_status": "ANC-3 Urgent", "thr_status": "Pending"},
        {"category": "PREGNANT_WOMAN", "name": "Manju Kashyap", "name_hi": "मंजू कश्यप", "label_en": "6 mo pregnant · 2nd Trimester", "label_hi": "6 माह गर्भवती · दूसरी तिमाही", "tier": "YELLOW", "reason_en": "Missed ANC visit — reschedule needed", "reason_hi": "ANC जांच छूटी — पुनः भेंट आवश्यक", "anc_pnc_status": "ANC-2 Due", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Deepa Shukla", "name_hi": "दीपा शुक्ला", "label_en": "4 mo pregnant · 2nd Trimester", "label_hi": "4 माह गर्भवती · दूसरी तिमाही", "tier": "GREEN", "reason_en": "ANC checkup & IFA tablets on track", "reason_hi": "ANC जांच और IFA गोलियां नियमित", "anc_pnc_status": "ANC-1 Completed", "thr_status": "Collected"},
        {"category": "PREGNANT_WOMAN", "name": "Rani Bind", "name_hi": "रानी बिंद", "label_en": "8 mo pregnant · 3rd Trimester", "label_hi": "8 माह गर्भवती · तीसरी तिमाही", "tier": "GREEN", "reason_en": "Birth preparedness & THR on track", "reason_hi": "प्रसव तैयारी व THR नियमित", "anc_pnc_status": "ANC-3 Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Pushpa Devi", "name_hi": "पुष्पा देवी", "label_en": "2 mo postpartum", "label_hi": "प्रसव के 2 माह बाद", "tier": "RED", "reason_en": "Missed postpartum THR pickup", "reason_hi": "प्रसवोत्तर THR वितरण छूट गया", "anc_pnc_status": "PNC Review Due", "thr_status": "Missed 1 cycle"},
        {"category": "LACTATING_MOTHER", "name": "Sarita Mishra", "name_hi": "सरिता मिश्रा", "label_en": "4 mo postpartum", "label_hi": "प्रसव के 4 माह बाद", "tier": "YELLOW", "reason_en": "Maternal weight & nutrition check due", "reason_hi": "मातृ वजन व पोषण जांच बाकी", "anc_pnc_status": "PNC Follow-up", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Nandini Patel", "name_hi": "नंदिनी पटेल", "label_en": "1 mo postpartum", "label_hi": "प्रसव के 1 माह बाद", "tier": "GREEN", "reason_en": "Exclusive breastfeeding & PNC counselled", "reason_hi": "केवल स्तनपान व PNC परामर्श पूर्ण", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
        {"category": "LACTATING_MOTHER", "name": "Kusum Devi", "name_hi": "कुसुम देवी", "label_en": "5 mo postpartum", "label_hi": "प्रसव के 5 माह बाद", "tier": "GREEN", "reason_en": "THR collected & maternal diet on track", "reason_hi": "THR प्राप्त व मातृ आहार नियमित", "anc_pnc_status": "PNC Completed", "thr_status": "Collected"},
    ],
}


def build_maternal_beneficiaries_for_ward(ward_id: str) -> list[dict[str, str]]:
    templates = _MATERNAL_TEMPLATES.get(ward_id, _MATERNAL_TEMPLATES["ward_1"])
    rows: list[dict[str, str]] = []
    for idx, item in enumerate(templates, start=1):
        rows.append(
            {
                "id": f"mat_{ward_id}_{idx:02d}",
                "ward_id": ward_id,
                "beneficiary_type": "MATERNAL",
                "category": item["category"],
                "name": item["name"],
                "name_hi": item["name_hi"],
                "gestation_or_postpartum_label": item["label_en"],
                "gestation_or_postpartum_label_hi": item["label_hi"],
                "tier": item["tier"],
                "reason_en": item["reason_en"],
                "reason_hi": item["reason_hi"],
                "anc_pnc_status": item["anc_pnc_status"],
                "thr_status": item["thr_status"],
            }
        )
    return rows


def seed_maternal_beneficiaries(db: Session) -> int:
    from app.models.core import MaternalBeneficiary

    db.query(MaternalBeneficiary).delete()
    total = 0
    for ward_id in ("ward_1", "ward_2", "ward_3", "ward_4", "ward_5"):
        for row in build_maternal_beneficiaries_for_ward(ward_id):
            db.add(MaternalBeneficiary(**row))
            total += 1
    db.flush()
    return total
