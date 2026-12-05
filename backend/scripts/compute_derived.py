"""Idempotent derived-data materialization pipeline for Nanha Kadam."""

from __future__ import annotations

import argparse
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
import sys
import uuid

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.session import SessionLocal, engine  # noqa: E402
from app.models import (  # noqa: E402
    Action,
    Alert,
    Child,
    Risk,
    RiskSnapshotWeekly,
    Thr,
    User,
    Ward,
    WardMetricsWeekly,
    WorkerImpactMonthly,
)
from scripts.load_synth import enable_sqlite_fk  # noqa: E402


def _iso_week(d: date) -> str:
    iso = d.isocalendar()
    return f"{iso.year}-W{iso.week:02d}"


def _det_uuid(table: str, pk: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_DNS, f"derived:{table}:{pk}"))


def compute_derived(session: Session, asof: date) -> dict[str, int]:
    """Materialize derived tables from risk, risk_reasons, and operational tables."""
    week_str = _iso_week(asof)
    month_str = asof.strftime("%Y-%m")
    asof_dt = datetime.combine(asof, time(0, 0), tzinfo=timezone.utc)

    risk_rows = list(session.execute(select(Risk).where(Risk.asof == asof)).scalars())
    risk_by_child = {r.child_id: r for r in risk_rows}

    children = list(session.execute(select(Child)).scalars())
    children_by_id = {c.child_id: c for c in children}

    wards = list(session.execute(select(Ward)).scalars())
    hero_ward_ids = {w.ward_id for w in wards if w.is_hero}

    # 1. risk_snapshot_weekly (Ward 3 hero trajectory snapshots)
    session.execute(
        delete(RiskSnapshotWeekly).where(RiskSnapshotWeekly.week == week_str)
    )
    snap_rows: list[RiskSnapshotWeekly] = []
    for r in risk_rows:
        child = children_by_id.get(r.child_id)
        if child is not None and child.ward_id in hero_ward_ids:
            snap_rows.append(
                RiskSnapshotWeekly(
                    child_id=r.child_id,
                    week=week_str,
                    tier=r.tier,
                    l2_flags=list(r.l2_flags or []),
                )
            )
    session.add_all(snap_rows)

    # 2. alerts (strictly from risk tier / l2_flags for asof)
    # Delete existing alerts created at asof_dt for idempotency
    session.execute(delete(Alert).where(Alert.created == asof_dt))
    alert_rows: list[Alert] = []
    for r in risk_rows:
        if r.tier in ("RED", "YELLOW"):
            alert_rows.append(
                Alert(
                    alert_id=f"alrt_{r.child_id}_{asof.isoformat()}_{r.tier}",
                    child_id=r.child_id,
                    created=asof_dt,
                    type=r.tier,
                    tier=r.tier,
                    acknowledged_at=None,
                    escalated_to=None,
                )
            )
        for flag in r.l2_flags or []:
            if flag in ("FLATLINE", "SILENT_DROPOFF", "MISSED_VACCINE", "HCM_DROPOFF"):
                alert_rows.append(
                    Alert(
                        alert_id=f"alrt_{r.child_id}_{asof.isoformat()}_{flag}",
                        child_id=r.child_id,
                        created=asof_dt,
                        type=flag,
                        tier=r.tier,
                        acknowledged_at=None,
                        escalated_to=None,
                    )
                )
    session.add_all(alert_rows)

    # 3. actions (mapped from risk action_code + age band + tier)
    session.execute(delete(Action).where(Action.created == asof_dt))
    action_rows: list[Action] = []
    for r in risk_rows:
        if r.tier in ("RED", "YELLOW") or (r.l2_flags and len(r.l2_flags) > 0):
            child = children_by_id.get(r.child_id)
            age_days = (asof - child.dob).days if child else 0
            age_band = "0_3Y" if age_days < 1095 else "3_6Y"
            trigger = r.l2_flags[0] if r.l2_flags else f"{r.l1_class}_{age_band}"
            due_date = asof + timedelta(days=2 if r.tier == "RED" else 7)
            action_id = f"act_{r.child_id}_{asof.isoformat()}"
            action_rows.append(
                Action(
                    action_id=action_id,
                    child_id=r.child_id,
                    created=asof_dt,
                    trigger=trigger,
                    tier=r.tier,
                    action_code=r.action_code,
                    due=due_date,
                    status="OPEN",
                    resolved_at=None,
                    client_uuid=_det_uuid("actions", action_id),
                    updated_at=asof_dt,
                    version=1,
                    deleted_at=None,
                )
            )
    session.add_all(action_rows)

    # 4. ward_metrics_weekly (excluding is_scripted and is_practice; excluding STOCKOUT from drop-off)
    session.execute(
        delete(WardMetricsWeekly).where(WardMetricsWeekly.week == week_str)
    )
    analytical_children = [
        c for c in children if not c.is_scripted and not c.is_practice
    ]
    analytical_ids = {c.child_id for c in analytical_children}

    thr_rows = list(
        session.execute(
            select(Thr).where(Thr.period == month_str, Thr.child_id.in_(analytical_ids))
        ).scalars()
    )
    if not thr_rows and analytical_ids:
        # Fallback to latest available period <= month_str
        latest_period = session.execute(
            select(Thr.period).where(Thr.period <= month_str).order_by(Thr.period.desc()).limit(1)
        ).scalar_one_or_none()
        if latest_period:
            thr_rows = list(
                session.execute(
                    select(Thr).where(
                        Thr.period == latest_period, Thr.child_id.in_(analytical_ids)
                    )
                ).scalars()
            )

    ward_metric_rows: list[WardMetricsWeekly] = []
    for w in wards:
        w_children = [c for c in analytical_children if c.ward_id == w.ward_id]
        w_child_ids = {c.child_id for c in w_children}
        total_n = len(w_children)
        drift_n = sum(
            1
            for cid in w_child_ids
            if cid in risk_by_child
            and (
                risk_by_child[cid].tier in ("YELLOW", "RED")
                or len(risk_by_child[cid].l2_flags or []) > 0
            )
        )
        drift_rate = round(drift_n / total_n, 4) if total_n > 0 else 0.0
        cluster_flag = drift_rate >= 0.20

        w_thr = [t for t in thr_rows if t.child_id in w_child_ids and t.entitled]
        stockout_n = sum(1 for t in w_thr if t.miss_reason == "STOCKOUT")
        non_stockout_thr = [t for t in w_thr if t.miss_reason != "STOCKOUT"]
        collected_n = sum(1 for t in non_stockout_thr if t.collected)
        thr_uptake = (
            round(collected_n / len(non_stockout_thr), 4)
            if len(non_stockout_thr) > 0
            else 1.0
        )

        ward_metric_rows.append(
            WardMetricsWeekly(
                ward_id=w.ward_id,
                week=week_str,
                drift_rate=drift_rate,
                drift_n=drift_n,
                cluster_flag=cluster_flag,
                thr_uptake=thr_uptake,
                dq_flags={
                    "stockout_excluded": stockout_n,
                    "total_analytical": total_n,
                },
            )
        )
    session.add_all(ward_metric_rows)

    # 5. worker_impact_monthly
    session.execute(
        delete(WorkerImpactMonthly).where(WorkerImpactMonthly.month == month_str)
    )
    aww_users = list(
        session.execute(select(User).where(User.role == "AWW")).scalars()
    )
    prior_risks = list(
        session.execute(select(Risk).where(Risk.asof < asof).order_by(Risk.asof.desc())).scalars()
    )
    latest_prior_by_child: dict[str, Risk] = {}
    for pr in prior_risks:
        if pr.child_id not in latest_prior_by_child:
            latest_prior_by_child[pr.child_id] = pr

    all_actions = list(session.execute(select(Action)).scalars())
    impact_rows: list[WorkerImpactMonthly] = []
    for u in aww_users:
        u_child_ids = {
            c.child_id for c in analytical_children if c.ward_id == u.ward_id
        }
        y2g = sum(
            1
            for cid in u_child_ids
            if cid in risk_by_child
            and risk_by_child[cid].tier == "GREEN"
            and cid in latest_prior_by_child
            and latest_prior_by_child[cid].tier == "YELLOW"
        )
        on_time = sum(
            1
            for a in all_actions
            if a.child_id in u_child_ids
            and a.status in ("DONE", "RE_MEASURED")
            and a.resolved_at is not None
            and a.resolved_at.date() <= a.due
        )
        impact_rows.append(
            WorkerImpactMonthly(
                user_id=u.user_id,
                month=month_str,
                yellow_to_green=y2g,
                on_time_actions=on_time,
            )
        )
    session.add_all(impact_rows)
    session.flush()

    return {
        "risk_snapshot_weekly": len(snap_rows),
        "alerts": len(alert_rows),
        "actions": len(action_rows),
        "ward_metrics_weekly": len(ward_metric_rows),
        "worker_impact_monthly": len(impact_rows),
    }


def get_slide7_metrics(db: Session, asof: date) -> dict:
    """Compute Slide 7 supervisor summary metrics purely from derived tables."""
    week_str = _iso_week(asof)
    month_str = asof.strftime("%Y-%m")
    asof_dt = datetime.combine(asof, time(0, 0), tzinfo=timezone.utc)

    ward_metrics = list(
        db.execute(
            select(WardMetricsWeekly).where(WardMetricsWeekly.week == week_str)
        ).scalars()
    )
    worker_impacts = list(
        db.execute(
            select(WorkerImpactMonthly).where(WorkerImpactMonthly.month == month_str)
        ).scalars()
    )
    alerts = list(db.execute(select(Alert).where(Alert.created == asof_dt)).scalars())
    actions = list(db.execute(select(Action).where(Action.created == asof_dt)).scalars())

    total_analytical = sum(
        int((wm.dq_flags or {}).get("total_analytical", 0)) for wm in ward_metrics
    )
    total_drift_n = sum(wm.drift_n for wm in ward_metrics)
    village_drift_rate = (
        round(total_drift_n / total_analytical, 4) if total_analytical > 0 else 0.0
    )
    cluster_wards = [wm.ward_id for wm in ward_metrics if wm.cluster_flag]
    avg_thr_uptake = (
        round(sum(wm.thr_uptake for wm in ward_metrics) / len(ward_metrics), 4)
        if ward_metrics
        else 0.0
    )

    return {
        "asof": asof.isoformat(),
        "week": week_str,
        "month": month_str,
        "total_analytical_children": total_analytical,
        "total_flagged_drift": total_drift_n,
        "village_drift_rate": village_drift_rate,
        "cluster_wards": cluster_wards,
        "avg_thr_uptake": avg_thr_uptake,
        "alerts_generated": len(alerts),
        "actions_open": sum(1 for a in actions if a.status == "OPEN"),
        "yellow_to_green_total": sum(wi.yellow_to_green for wi in worker_impacts),
        "on_time_actions_total": sum(wi.on_time_actions for wi in worker_impacts),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Compute derived tables for Nanha Kadam.")
    parser.add_argument("--asof", type=str, required=True, help="YYYY-MM-DD")
    args = parser.parse_args()

    asof_date = date.fromisoformat(args.asof)
    enable_sqlite_fk(engine)
    with SessionLocal() as session:
        counts = compute_derived(session, asof_date)
        session.commit()
        summary = get_slide7_metrics(session, asof_date)

    print("Computed derived tables:", counts)
    print("Slide 7 metrics:", summary)


if __name__ == "__main__":
    main()
