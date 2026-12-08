"""Persist the worker's action override and publish offline completions."""

from alembic import op
import sqlalchemy as sa

revision = "0011_action_completion"
down_revision = "0010_merge_field_assist"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("actions", sa.Column("override_not_applicable", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("actions", sa.Column("override_reason", sa.String(64)))
    op.add_column("actions", sa.Column("override_note", sa.String(500)))
    op.add_column("actions", sa.Column("override_by", sa.String(64)))
    op.add_column("actions", sa.Column("override_at", sa.DateTime(timezone=True)))
    op.add_column("actions", sa.Column("received_at", sa.DateTime(timezone=True)))
    op.create_index("ix_actions_received_at", "actions", ["received_at"])


def downgrade() -> None:
    op.drop_index("ix_actions_received_at", table_name="actions")
    for column in ("received_at", "override_at", "override_by", "override_note", "override_reason", "override_not_applicable"):
        op.drop_column("actions", column)
