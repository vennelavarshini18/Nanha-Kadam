"""Store a coarse visit coaching signal."""

from alembic import op
import sqlalchemy as sa

revision = "0006_visit_coaching"
down_revision = "0005_orm_schema_alignment"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("visits", sa.Column("gps_coaching", sa.String(24), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("visits") as batch:
        batch.drop_column("gps_coaching")
