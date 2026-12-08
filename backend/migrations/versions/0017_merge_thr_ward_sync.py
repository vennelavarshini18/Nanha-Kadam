"""Merge the THR lifecycle and ward sync health migration branches."""

revision = "0017_merge_thr_ward_sync"
down_revision = ("0016_thr_lifecycle", "0016_ward_sync_health")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
