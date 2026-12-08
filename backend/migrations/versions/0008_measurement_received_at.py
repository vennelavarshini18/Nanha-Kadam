"""Record when measurements become available for sync."""

from alembic import op
import sqlalchemy as sa

revision = "0008_measurement_received_at"
down_revision = "0007_followup_agent"
branch_labels = None
depends_on = None


def upgrade() -> None:
    timestamp_type = sa.DateTime(timezone=True)
    op.add_column("measurements", sa.Column("received_at", timestamp_type, nullable=True))
    measurements = sa.table("measurements", sa.column("received_at", timestamp_type))
    # Publish existing measurements once so clients can recover uploads skipped before this migration.
    if op.get_context().dialect.name == "sqlite":
        applied_at = sa.func.strftime("%Y-%m-%d %H:%M:%f000", "now")
    else:
        applied_at = sa.func.clock_timestamp()
    op.execute(measurements.update().values(received_at=applied_at))
    op.create_index("ix_measurements_received_at", "measurements", ["received_at"])


def downgrade() -> None:
    op.drop_index("ix_measurements_received_at", table_name="measurements")
    op.drop_column("measurements", "received_at")
