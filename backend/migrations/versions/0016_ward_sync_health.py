"""Record the last completed pull for each Anganwadi worker."""
from alembic import op
import sqlalchemy as sa

revision = "0016_ward_sync_health"
down_revision = "0015_recovery_hysteresis"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("last_sync_at", sa.DateTime(timezone=True)))


def downgrade() -> None:
    op.drop_column("users", "last_sync_at")
