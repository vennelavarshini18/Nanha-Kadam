"""Store immutable follow-up transitions."""

from alembic import op
import sqlalchemy as sa

revision = "0009_visit_followup_events"
down_revision = "0008_measurement_received_at"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "visit_followup_events",
        sa.Column("event_id", sa.String(36), primary_key=True),
        sa.Column("followup_id", sa.String(36), nullable=False),
        sa.Column("stage", sa.String(16), nullable=False),
        sa.Column("child_id", sa.String(64), sa.ForeignKey("children.child_id"), nullable=False),
        sa.Column("ward_id", sa.String(64), sa.ForeignKey("ward.ward_id"), nullable=False),
        sa.Column("actor_id", sa.String(64), sa.ForeignKey("users.user_id"), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("task", sa.String(240)),
        sa.Column("due", sa.Date()),
        sa.Column("owner", sa.String(16)),
        sa.Column("client_uuid", sa.String(36), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("followup_id", "stage", name="uq_followup_stage"),
    )
    op.create_index("ix_visit_followup_events_client_uuid", "visit_followup_events", ["client_uuid"], unique=True)
    op.create_index("ix_visit_followup_events_followup_id", "visit_followup_events", ["followup_id"])
    op.create_index("ix_visit_followup_events_ward_id", "visit_followup_events", ["ward_id"])


def downgrade() -> None:
    op.drop_table("visit_followup_events")
