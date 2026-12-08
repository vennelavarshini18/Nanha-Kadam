"""Distinguish unassessed oedema from an observed absence."""

from alembic import op
import sqlalchemy as sa

revision = "0012_optional_oedema"
down_revision = "0011_action_completion"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("measurements") as batch:
        batch.alter_column("oedema", existing_type=sa.Boolean(), nullable=True)


def downgrade() -> None:
    measurements = sa.table("measurements", sa.column("oedema", sa.Boolean()))
    op.execute(measurements.update().where(measurements.c.oedema.is_(None)).values(oedema=False))
    with op.batch_alter_table("measurements") as batch:
        batch.alter_column("oedema", existing_type=sa.Boolean(), nullable=False)
