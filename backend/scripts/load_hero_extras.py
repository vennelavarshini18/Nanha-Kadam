"""Deterministic Hero-Ward (Ward 3) operational extras generator and loader."""

from __future__ import annotations

import argparse
from datetime import date, datetime, time, timedelta, timezone
import json
import math
from pathlib import Path
import random
import sys

import pandas as pd
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.session import SessionLocal, engine  # noqa: E402
from app.models import (  # noqa: E402
    Child,
    CounsellingPlay,
    GpsPing,
    Household,
    Measurement,
    MeasurementAudit,
    Referral,
    ReferralEvent,
    Share,
    ThrMovement,
    ThrStock,
    User,
    Visit,
    VoiceLog,
    Ward,
)
from scripts.load_synth import enable_sqlite_fk  # noqa: E402


def _haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return round(2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a)), 1)


def _load_content_json(filename: str) -> list[dict]:
    path = REPO_ROOT / "content" / filename
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return data
    return []


def _load_ward3_errors(ward_id: str) -> dict[str, dict]:
    err_path = REPO_ROOT / "data/synth/errors.parquet"
    if not err_path.exists():
        return {}
    df = pd.read_parquet(err_path)
    df = df[df["ward_id"] == ward_id]
    return {str(r.meas_id): r._asdict() for r in df.itertuples(index=False)}


def load_hero_extras(session: Session, seed: int, asof: date) -> dict[str, int]:
    """Populate Ward 3 hero-only operational tables deterministically."""
    rng = random.Random(seed)

    hero_ward = session.execute(select(Ward).where(Ward.is_hero.is_(True))).scalar_one()
    ward_id = hero_ward.ward_id

    aww_user = session.execute(
        select(User).where(User.ward_id == ward_id, User.role == "AWW")
    ).scalar_one()

    # Clear hero-only tables for idempotency
    for model in (
        CounsellingPlay,
        Share,
        ReferralEvent,
        GpsPing,
        VoiceLog,
        MeasurementAudit,
        ThrMovement,
    ):
        session.execute(delete(model))
    session.flush()

    ward_children = {
        c.child_id: c
        for c in session.execute(select(Child).where(Child.ward_id == ward_id)).scalars()
    }
    child_ids = set(ward_children.keys())

    ward_households = {
        h.household_id: h
        for h in session.execute(select(Household).where(Household.ward_id == ward_id)).scalars()
    }

    ward_measurements = list(
        session.execute(
            select(Measurement)
            .where(Measurement.child_id.in_(child_ids))
            .order_by(Measurement.date, Measurement.meas_id)
        ).scalars()
    )

    ward_errors = _load_ward3_errors(ward_id)

    # 1. measurement_audit & 2. voice_log
    audit_rows: list[MeasurementAudit] = []
    voice_rows: list[VoiceLog] = []
    voice_idx = 0

    for idx, m in enumerate(ward_measurements):
        is_voice = (idx % 3 == 0)
        entry_method = "VOICE" if is_voice else "TYPED"
        err = ward_errors.get(m.meas_id)
        entered_at = m.measured_at or datetime.combine(m.date, time(4, 30), tzinfo=timezone.utc)
        if entered_at.tzinfo is None:
            entered_at = entered_at.replace(tzinfo=timezone.utc)

        edited_from = None
        guardian_msg = None
        if err is not None:
            edited_from = f"{err['field']}:{err['corrupted_value']}->{err['clean_value']}"
            guardian_msg = "मान गलत लग रहा है, कृपया दोबारा जांचें।"

        audit_rows.append(
            MeasurementAudit(
                meas_id=m.meas_id,
                entered_by=aww_user.user_id,
                entered_at=entered_at,
                entry_method=entry_method,
                device_id="dev_ward3_aww_01",
                edited_from=edited_from,
                guardian_msg=guardian_msg,
                accepted=True,
            )
        )

        if is_voice:
            voice_idx += 1
            child = ward_children[m.child_id]
            child_label = child.name_hi or child.name or m.child_id
            muac_part = f", बांह {m.muac_cm:.1f} सेमी" if m.muac_cm is not None else ""
            transcript = (
                f"{child_label} का वजन {m.weight_kg:.1f} किलो, "
                f"लंबाई {m.len_ht_cm:.1f} सेमी{muac_part}।"
            )
            extracted = {
                "child_ref": m.child_id,
                "weight_kg": round(m.weight_kg, 1),
                "len_ht_cm": round(m.len_ht_cm, 1),
                "muac_cm": round(m.muac_cm, 1) if m.muac_cm is not None else None,
                "oedema": bool(m.oedema),
                "symptoms": [],
                "notes_hi": "आंगनवाड़ी केंद्र पर माप दर्ज।",
                "unclear_fields": [],
            }
            voice_rows.append(
                VoiceLog(
                    utt_id=f"utt_w3_{voice_idx:04d}",
                    user_id=aww_user.user_id,
                    ts=entered_at,
                    transcript_hi=transcript,
                    asr_conf=round(rng.uniform(0.86, 0.98), 2),
                    extracted_json=extracted,
                    confirmed=True,
                    corrected_fields=[err["field"]] if err else [],
                )
            )

    session.add_all(audit_rows)
    session.add_all(voice_rows)

    # 3. gps_pings (linked strictly to Ward 3 visits)
    ward_visits = list(
        session.execute(
            select(Visit)
            .where(Visit.child_id.in_(child_ids))
            .order_by(Visit.planned, Visit.visit_id)
        ).scalars()
    )
    base_lat, base_lng = 26.8467, 80.9462  # Fictional village coordinates (Lucknow region)
    gps_rows: list[GpsPing] = []
    for v_idx, v in enumerate(ward_visits, start=1):
        child = ward_children[v.child_id]
        hh = ward_households[child.household_id]
        hh_lat = hh.lat if hh.lat is not None else base_lat + rng.uniform(-0.002, 0.002)
        hh_lng = hh.lng if hh.lng is not None else base_lng + rng.uniform(-0.002, 0.002)
        # Keep most pings within 150m (VERIFIED), occasional weak ping
        offset = 0.0005 if v_idx % 5 != 0 else 0.0018
        ping_lat = round(hh_lat + rng.uniform(-offset, offset), 6)
        ping_lng = round(hh_lng + rng.uniform(-offset, offset), 6)
        dist_m = _haversine_m(hh_lat, hh_lng, ping_lat, ping_lng)
        if dist_m <= 150.0:
            v.gps_status = "VERIFIED"
        elif dist_m <= 300.0:
            v.gps_status = "WEAK"
        else:
            v.gps_status = "UNVERIFIED"
        v.lat = ping_lat
        v.lng = ping_lng
        v.dist_m = dist_m

        visit_ts = datetime.combine(v.actual or v.planned, time(5, 0), tzinfo=timezone.utc)
        gps_rows.append(
            GpsPing(
                ping_id=f"ping_w3_{v_idx:04d}",
                visit_id=v.visit_id,
                ts=visit_ts,
                lat=ping_lat,
                lng=ping_lng,
                accuracy_m=round(rng.uniform(8.0, 35.0), 1),
            )
        )
    session.add_all(gps_rows)

    # 4. referral_events & 5. shares (linked strictly to Ward 3 referrals)
    ward_referrals = list(
        session.execute(
            select(Referral)
            .where(Referral.child_id.in_(child_ids))
            .order_by(Referral.created, Referral.ref_id)
        ).scalars()
    )
    ref_event_rows: list[ReferralEvent] = []
    share_rows: list[Share] = []
    ev_idx = 0
    sh_idx = 0
    for ref in ward_referrals:
        ev_idx += 1
        ref_event_rows.append(
            ReferralEvent(
                event_id=f"rev_w3_{ev_idx:04d}",
                ref_id=ref.ref_id,
                ts=ref.created,
                status="GENERATED",
                actor=aww_user.user_id,
            )
        )
        ev_idx += 1
        ref_event_rows.append(
            ReferralEvent(
                event_id=f"rev_w3_{ev_idx:04d}",
                ref_id=ref.ref_id,
                ts=ref.created + timedelta(hours=2),
                status="SENT",
                actor=aww_user.user_id,
            )
        )
        sh_idx += 1
        share_rows.append(
            Share(
                share_id=f"shr_w3_{sh_idx:04d}",
                ref_id=ref.ref_id,
                channel="WHATSAPP_WA_ME",
                ts=ref.created + timedelta(minutes=15),
                recipient_role="ASHA",
            )
        )
        sh_idx += 1
        share_rows.append(
            Share(
                share_id=f"shr_w3_{sh_idx:04d}",
                ref_id=ref.ref_id,
                channel="PDF_SLIP",
                ts=ref.created + timedelta(minutes=20),
                recipient_role="NRC",
            )
        )
    session.add_all(ref_event_rows)
    session.add_all(share_rows)

    # 6. counselling_plays (linked strictly to Ward 3 visits / children)
    scripts = _load_content_json("sunaiye_scripts.json") or _load_content_json("counselling_scripts.json")
    audio_ids = [s.get("code", f"aud_{i:02d}") for i, s in enumerate(scripts, start=1)] or [
        "aud_iycf_01",
        "aud_ors_diarrhoea_02",
        "aud_thr_recipe_03",
    ]
    play_rows: list[CounsellingPlay] = []
    for p_idx, v in enumerate(ward_visits, start=1):
        play_ts = datetime.combine(v.actual or v.planned, time(5, 15), tzinfo=timezone.utc)
        play_rows.append(
            CounsellingPlay(
                play_id=f"ply_w3_{p_idx:04d}",
                child_id=v.child_id,
                audio_id=audio_ids[(p_idx - 1) % len(audio_ids)],
                ts=play_ts,
                completed=(p_idx % 4 != 0),
            )
        )
    session.add_all(play_rows)

    # 7. thr_movement (consistent with Ward 3's thr_stock)
    ward_stock = list(
        session.execute(
            select(ThrStock)
            .where(ThrStock.ward_id == ward_id)
            .order_by(ThrStock.month)
        ).scalars()
    )
    move_rows: list[ThrMovement] = []
    mv_idx = 0
    for st in ward_stock:
        mv_date = date.fromisoformat(f"{st.month}-01")
        if st.received > 0:
            mv_idx += 1
            move_rows.append(
                ThrMovement(
                    move_id=f"mov_w3_{mv_idx:04d}",
                    ward_id=ward_id,
                    date=mv_date,
                    qty=st.received,
                    type="RECEIPT",
                )
            )
        if st.issued > 0:
            mv_idx += 1
            move_rows.append(
                ThrMovement(
                    move_id=f"mov_w3_{mv_idx:04d}",
                    ward_id=ward_id,
                    date=mv_date + timedelta(days=4),
                    qty=-st.issued,
                    type="ISSUE",
                )
            )
        if st.stockout_days > 0 or st.stockout_flag:
            mv_idx += 1
            move_rows.append(
                ThrMovement(
                    move_id=f"mov_w3_{mv_idx:04d}",
                    ward_id=ward_id,
                    date=mv_date + timedelta(days=10),
                    qty=0,
                    type="STOCKOUT",
                )
            )
    session.add_all(move_rows)
    session.flush()

    return {
        "measurement_audit": len(audit_rows),
        "voice_log": len(voice_rows),
        "gps_pings": len(gps_rows),
        "referral_events": len(ref_event_rows),
        "shares": len(share_rows),
        "counselling_plays": len(play_rows),
        "thr_movement": len(move_rows),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Load Ward 3 hero operational extras.")
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--asof", type=str, required=True, help="YYYY-MM-DD")
    args = parser.parse_args()

    asof_date = date.fromisoformat(args.asof)
    enable_sqlite_fk(engine)
    with SessionLocal() as session:
        counts = load_hero_extras(session, args.seed, asof_date)
        session.commit()
    print("Loaded Ward 3 hero extras:", counts)


if __name__ == "__main__":
    main()
