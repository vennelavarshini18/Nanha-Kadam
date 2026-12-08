"""Keep VHSND verification evidence alongside the original weighing session."""

from alembic import op
import sqlalchemy as sa


revision = "0006_vhsnd_weight_checks"
down_revision = "0005_orm_schema_alignment"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("vhsnd_session", sa.Column("scale_label", sa.String(32), nullable=True))
    op.create_table(
        "vhsnd_weight_checks",
        sa.Column("session_id", sa.String(64), sa.ForeignKey("vhsnd_session.session_id"), primary_key=True),
        sa.Column("ward_id", sa.String(64), sa.ForeignKey("ward.ward_id"), nullable=False),
        sa.Column("eligible_count", sa.Integer(), nullable=False),
        sa.Column("shifted_count", sa.Integer(), nullable=False),
        sa.Column("direction", sa.String(5), nullable=False),
        sa.Column("samples", sa.JSON(), nullable=False),
        sa.Column("completed_by", sa.String(64), nullable=True),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("client_uuid", sa.String(36), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_vhsnd_weight_checks_ward_id", "vhsnd_weight_checks", ["ward_id"])
    op.create_index("ix_vhsnd_weight_checks_received_at", "vhsnd_weight_checks", ["received_at"])
    op.create_index("ix_vhsnd_weight_checks_client_uuid", "vhsnd_weight_checks", ["client_uuid"], unique=True)


def downgrade() -> None:
    op.drop_table("vhsnd_weight_checks")
    op.drop_column("vhsnd_session", "scale_label")
