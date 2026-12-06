"""remaining_features: additive tables and columns for S0 (F2, F5, F8, F9, F10, F11, F17)

Revision ID: 0004_remaining_features
Revises: 0003_f3_vaccines
Create Date: 2026-12-06 21:45:00.000000
"""
from alembic import op
import sqlalchemy as sa

revision = "0004_remaining_features"
down_revision = "0003_f3_vaccines"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Additive columns on measurements (F2, F17)
    op.add_column("measurements", sa.Column("session_id", sa.String(length=64), nullable=True))
    op.add_column("measurements", sa.Column("entry_mode", sa.String(length=16), nullable=True))
    op.add_column("measurements", sa.Column("muac_band", sa.String(length=16), nullable=True))
    op.create_index("ix_measurements_session_id", "measurements", ["session_id"], unique=False)

    # Additive columns on visits (F5)
    op.add_column("visits", sa.Column("dist_bucket", sa.String(length=32), nullable=True))
    op.add_column("visits", sa.Column("accuracy_m", sa.Float(), nullable=True))

    # Additive columns on risk (F11)
    op.add_column("risk", sa.Column("forecast_weeks_low", sa.Float(), nullable=True))
    op.add_column("risk", sa.Column("forecast_weeks_high", sa.Float(), nullable=True))

    # New table: vhsnd_session (F2)
    op.create_table(
        "vhsnd_session",
        sa.Column("session_id", sa.String(length=64), nullable=False),
        sa.Column("ward_id", sa.String(length=64), nullable=False),
        sa.Column("session_date", sa.Date(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("n_due", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("n_measured", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("n_absent", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("mode", sa.String(length=16), nullable=False, server_default="LIVE"),
        sa.Column("client_uuid", sa.String(length=64), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["ward_id"], ["ward.ward_id"]),
        sa.PrimaryKeyConstraint("session_id"),
    )
    op.create_index("ix_vhsnd_session_ward_id", "vhsnd_session", ["ward_id"], unique=False)
    op.create_index("ix_vhsnd_session_session_date", "vhsnd_session", ["session_date"], unique=False)
    op.create_index("ix_vhsnd_session_client_uuid", "vhsnd_session", ["client_uuid"], unique=True)

    # New table: readiness_status (F8)
    op.create_table(
        "readiness_status",
        sa.Column("user_id", sa.String(length=64), nullable=False),
        sa.Column("asof", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("reasons_json", sa.JSON(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.user_id"]),
        sa.PrimaryKeyConstraint("user_id", "asof"),
    )

    # New table: dq_events (F9)
    op.create_table(
        "dq_events",
        sa.Column("dq_id", sa.String(length=64), nullable=False),
        sa.Column("ward_id", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.String(length=64), nullable=True),
        sa.Column("meas_id", sa.String(length=64), nullable=True),
        sa.Column("type", sa.String(length=32), nullable=False),
        sa.Column("severity", sa.String(length=16), nullable=False, server_default="MED"),
        sa.Column("source", sa.String(length=32), nullable=True),
        sa.Column("detected_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        sa.Column("resolution", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(["meas_id"], ["measurements.meas_id"]),
        sa.ForeignKeyConstraint(["user_id"], ["users.user_id"]),
        sa.ForeignKeyConstraint(["ward_id"], ["ward.ward_id"]),
        sa.PrimaryKeyConstraint("dq_id"),
    )
    op.create_index("ix_dq_events_ward_id", "dq_events", ["ward_id"], unique=False)
    op.create_index("ix_dq_events_user_id", "dq_events", ["user_id"], unique=False)
    op.create_index("ix_dq_events_meas_id", "dq_events", ["meas_id"], unique=False)
    op.create_index("ix_dq_events_type", "dq_events", ["type"], unique=False)

    # New table: supply_reports (F10)
    op.create_table(
        "supply_reports",
        sa.Column("report_id", sa.String(length=64), nullable=False),
        sa.Column("ward_id", sa.String(length=64), nullable=False),
        sa.Column("month", sa.String(length=16), nullable=False),
        sa.Column("kind", sa.String(length=32), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("reported_by", sa.String(length=64), nullable=False),
        sa.Column("reported_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="OPEN"),
        sa.Column("client_uuid", sa.String(length=64), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["reported_by"], ["users.user_id"]),
        sa.ForeignKeyConstraint(["ward_id"], ["ward.ward_id"]),
        sa.PrimaryKeyConstraint("report_id"),
    )
    op.create_index("ix_supply_reports_ward_id", "supply_reports", ["ward_id"], unique=False)
    op.create_index("ix_supply_reports_month", "supply_reports", ["month"], unique=False)
    op.create_index("ix_supply_reports_reported_by", "supply_reports", ["reported_by"], unique=False)
    op.create_index("ix_supply_reports_client_uuid", "supply_reports", ["client_uuid"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_supply_reports_client_uuid", table_name="supply_reports")
    op.drop_index("ix_supply_reports_reported_by", table_name="supply_reports")
    op.drop_index("ix_supply_reports_month", table_name="supply_reports")
    op.drop_index("ix_supply_reports_ward_id", table_name="supply_reports")
    op.drop_table("supply_reports")

    op.drop_index("ix_dq_events_type", table_name="dq_events")
    op.drop_index("ix_dq_events_meas_id", table_name="dq_events")
    op.drop_index("ix_dq_events_user_id", table_name="dq_events")
    op.drop_index("ix_dq_events_ward_id", table_name="dq_events")
    op.drop_table("dq_events")

    op.drop_table("readiness_status")

    op.drop_index("ix_vhsnd_session_client_uuid", table_name="vhsnd_session")
    op.drop_index("ix_vhsnd_session_session_date", table_name="vhsnd_session")
    op.drop_index("ix_vhsnd_session_ward_id", table_name="vhsnd_session")
    op.drop_table("vhsnd_session")

    op.drop_column("risk", "forecast_weeks_high")
    op.drop_column("risk", "forecast_weeks_low")

    op.drop_column("visits", "accuracy_m")
    op.drop_column("visits", "dist_bucket")

    op.drop_index("ix_measurements_session_id", table_name="measurements")
    op.drop_column("measurements", "muac_band")
    op.drop_column("measurements", "entry_mode")
    op.drop_column("measurements", "session_id")
