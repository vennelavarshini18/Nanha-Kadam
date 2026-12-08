"""Reconcile worker-confirmed pickups with the canonical ration records."""

from alembic import op
import sqlalchemy as sa

revision = "0013_sync_confirmed_ration_pickups"
down_revision = "0012_optional_oedema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_context().dialect.name == "postgresql":
        # This revision ID exceeds Alembic's default 32-character version column.
        op.alter_column("alembic_version", "version_num", type_=sa.String(64))

    op.add_column("thr", sa.Column("pickup_recorded_at", sa.DateTime(timezone=True)))
    op.create_index("ix_thr_pickup_recorded_at", "thr", ["pickup_recorded_at"])

    ration = sa.table(
        "thr", sa.column("child_id", sa.String()), sa.column("ward_id", sa.String()),
        sa.column("period", sa.String()), sa.column("entitled", sa.Boolean()),
        sa.column("collected", sa.Boolean()), sa.column("collected_on", sa.Date()),
        sa.column("miss_reason", sa.String()), sa.column("pickup_recorded_at", sa.DateTime(timezone=True)),
    )
    event = sa.table(
        "followup_events", sa.column("case_id", sa.String()), sa.column("ward_id", sa.String()),
        sa.column("deleted_at", sa.DateTime(timezone=True)), sa.column("kind", sa.String()),
        sa.column("snapshot", sa.JSON()),
    )
    day_text = event.c.snapshot["asof"].as_string()
    first_pickup = sa.select(sa.func.min(day_text)).where(
        event.c.case_id == sa.literal("thr:") + ration.c.child_id,
        event.c.ward_id == ration.c.ward_id,
        event.c.kind == "PICKUP_CONFIRMED",
        event.c.deleted_at.is_(None),
        event.c.snapshot["episode"].as_string() == ration.c.period,
        sa.func.substr(day_text, 1, 7) >= ration.c.period,
    ).correlate(ration).scalar_subquery()
    if op.get_context().dialect.name == "sqlite":
        pickup_date = first_pickup
        received = sa.func.strftime("%Y-%m-%d %H:%M:%f000", "now")
    else:
        pickup_date = sa.cast(first_pickup, sa.Date())
        received = sa.func.clock_timestamp()
    op.execute(ration.update().where(
        ration.c.entitled.is_(True), ration.c.collected.is_(False), first_pickup.is_not(None),
    ).values(collected=True, collected_on=pickup_date, miss_reason=None, pickup_recorded_at=received))


def downgrade() -> None:
    op.drop_index("ix_thr_pickup_recorded_at", table_name="thr")
    op.drop_column("thr", "pickup_recorded_at")
