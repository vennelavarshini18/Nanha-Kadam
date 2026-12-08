"""Join the field assistance and visit coaching migration histories."""

revision = "0010_merge_field_assist"
down_revision = ("0009_visit_followup_events", "0009_merge_visit_coaching")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
