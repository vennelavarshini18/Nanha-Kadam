"""Persist worker-approved follow-ups and the evidence behind them."""

from alembic import op
import sqlalchemy as sa

revision = "0007_followup_agent"
down_revision = "0006_vhsnd_weight_checks"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "followup_events",
        sa.Column("event_id", sa.String(64), primary_key=True),
        sa.Column("ward_id", sa.String(64), sa.ForeignKey("ward.ward_id"), nullable=False),
        sa.Column("case_id", sa.String(80), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("actor_id", sa.String(64), sa.ForeignKey("users.user_id"), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("client_uuid", sa.String(36), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_followup_events_ward_id", "followup_events", ["ward_id"])
    op.create_index("ix_followup_events_received_at", "followup_events", ["received_at"])
    op.create_index("ix_followup_events_client_uuid", "followup_events", ["client_uuid"], unique=True)


def downgrade() -> None:
    op.drop_table("followup_events")
