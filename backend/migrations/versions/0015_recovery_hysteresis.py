"""Persist dated risk recovery decisions."""

from alembic import op
import sqlalchemy as sa

revision = "0015_recovery_hysteresis"
down_revision = "0014_child_registration"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("risk", sa.Column("tier_transition", sa.String(24)))
    op.add_column("risk", sa.Column("recovery_gate_reason", sa.JSON()))
    op.add_column("risk", sa.Column("trigger", sa.String(32)))


def downgrade():
    op.drop_column("risk", "trigger")
    op.drop_column("risk", "recovery_gate_reason")
    op.drop_column("risk", "tier_transition")
