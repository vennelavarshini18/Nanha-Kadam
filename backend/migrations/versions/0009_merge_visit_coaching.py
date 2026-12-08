"""Join the visit coaching and follow-up sync migration histories."""

revision = "0009_merge_visit_coaching"
down_revision = ("0006_visit_coaching", "0008_measurement_received_at")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
