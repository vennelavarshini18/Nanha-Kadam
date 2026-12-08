"""Add household pickup codes and THR lifecycle records."""

from alembic import op
import sqlalchemy as sa

from app.db.thr_ids import family_code

revision = "0016_thr_lifecycle"
down_revision = "0015_recovery_hysteresis"
branch_labels = None
depends_on = None


def _metadata():
    return (
        sa.Column("client_uuid", sa.String(36), nullable=False, unique=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("deleted_at", sa.DateTime(timezone=True)),
    )


def upgrade():
    op.add_column("households", sa.Column("family_ration_code", sa.String(4)))
    households = sa.table("households", sa.column("household_id", sa.String), sa.column("family_ration_code", sa.String))
    if not op.get_context().as_sql:
        bind = op.get_bind()
        ids = bind.execute(sa.select(households.c.household_id)).scalars().all()
        if ids:
            bind.execute(
                households.update().where(households.c.household_id == sa.bindparam("target"))
                .values(family_ration_code=sa.bindparam("code")),
                [{"target": key, "code": family_code(key)} for key in ids],
            )
    for column in (
        sa.Column("verification_mode", sa.String(32)), sa.Column("entered_ration_code", sa.String(4)),
        sa.Column("stock_ledger_id", sa.String(36)), sa.Column("needs_review", sa.Boolean()),
    ):
        op.add_column("thr", column)
    op.create_table(
        "thr_stock_ledger",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("ward_id", sa.String(64), sa.ForeignKey("ward.ward_id"), nullable=False),
        sa.Column("cycle_month", sa.String(7), nullable=False),
        sa.Column("batch_code", sa.String(64), nullable=False),
        sa.Column("product_type", sa.String(32), nullable=False),
        sa.Column("entry_type", sa.String(24), nullable=False),
        sa.Column("packets_delta", sa.Integer(), nullable=False),
        sa.Column("balance_after", sa.Integer(), nullable=False),
        sa.Column("expiry_date", sa.Date()),
        sa.Column("child_id", sa.String(64), sa.ForeignKey("children.child_id")),
        sa.Column("recorded_by", sa.String(64), sa.ForeignKey("users.user_id"), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        *_metadata(),
    )
    op.create_table(
        "thr_callbacks",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("ward_id", sa.String(64), sa.ForeignKey("ward.ward_id"), nullable=False),
        sa.Column("child_id", sa.String(64), sa.ForeignKey("children.child_id"), nullable=False),
        sa.Column("household_id", sa.String(64), sa.ForeignKey("households.household_id"), nullable=False),
        sa.Column("thr_event_id", sa.String(64)),
        sa.Column("cycle_month", sa.String(7), nullable=False),
        sa.Column("selection_reason", sa.String(32), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        sa.Column("callback_channel", sa.String(24), nullable=False),
        sa.Column("notes", sa.Text()),
        sa.Column("resolved_by", sa.String(64), sa.ForeignKey("users.user_id")),
        sa.Column("resolved_at", sa.DateTime(timezone=True)),
        *_metadata(),
        sa.UniqueConstraint("ward_id", "household_id", "cycle_month", name="uq_thr_callback_cycle"),
    )
    for table in ("thr_stock_ledger", "thr_callbacks"):
        for column in ("ward_id", "cycle_month"):
            op.create_index(f"ix_{table}_{column}", table, [column])


def downgrade():
    op.drop_table("thr_callbacks")
    op.drop_table("thr_stock_ledger")
    for name in ("needs_review", "stock_ledger_id", "entered_ration_code", "verification_mode"):
        op.drop_column("thr", name)
    op.drop_column("households", "family_ration_code")
