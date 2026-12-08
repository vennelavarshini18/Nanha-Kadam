"""Register children offline and audit household location changes."""

from uuid import NAMESPACE_URL, uuid5

from alembic import op
import sqlalchemy as sa

revision = "0014_child_registration"
down_revision = "0013_sync_confirmed_ration_pickups"
branch_labels = None
depends_on = None


def upgrade():
    timestamp = sa.DateTime(timezone=True)
    op.add_column("households", sa.Column("client_uuid", sa.String(36)))
    op.add_column("households", sa.Column("updated_at", timestamp))
    op.add_column("households", sa.Column("version", sa.Integer(), server_default="1", nullable=False))
    op.add_column("households", sa.Column("deleted_at", timestamp))
    households = sa.table("households", sa.column("household_id"), sa.column("client_uuid"),
                          sa.column("updated_at", timestamp))
    bind = op.get_bind()
    bind.execute(households.update().values(updated_at=sa.func.now()))
    for key in bind.execute(sa.select(households.c.household_id)).scalars().all():
        bind.execute(households.update().where(households.c.household_id == key).values(
            client_uuid=str(uuid5(NAMESPACE_URL, f"nanha-kadam/households/{key}")),
        ))
    with op.batch_alter_table("households") as batch:
        batch.alter_column("client_uuid", existing_type=sa.String(36), nullable=False)
        batch.alter_column("updated_at", existing_type=timestamp, server_default=sa.func.now(), nullable=False)
        batch.create_index("ix_households_client_uuid", ["client_uuid"], unique=True)
    op.add_column("households", sa.Column("geo_accuracy_m", sa.Float()))
    op.add_column("households", sa.Column("geo_updated_at", timestamp))
    op.add_column("households", sa.Column("geo_updated_by", sa.String(64)))
    op.add_column("households", sa.Column("geo_update_reason", sa.String(32)))
    op.add_column("children", sa.Column("mother_name", sa.String(120)))
    op.add_column("children", sa.Column("father_or_guardian_name", sa.String(120)))
    op.add_column("children", sa.Column("caregiver_phone", sa.String(32)))
    op.add_column("children", sa.Column("mcp_card_verified", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column("children", sa.Column("migrated_on", sa.Date()))
    op.add_column("children", sa.Column("migration_reason", sa.String(240)))
    for table in ("households", "children", "illness", "immunisation", "visits"):
        op.add_column(table, sa.Column("received_at", timestamp))
        op.create_index(f"ix_{table}_received_at", table, ["received_at"])
    op.create_table(
        "household_location_updates",
        sa.Column("event_id", sa.String(36), primary_key=True),
        sa.Column("household_id", sa.String(64), sa.ForeignKey("households.household_id"), nullable=False),
        sa.Column("ward_id", sa.String(64), sa.ForeignKey("ward.ward_id"), nullable=False),
        sa.Column("actor_id", sa.String(64), sa.ForeignKey("users.user_id"), nullable=False),
        sa.Column("reason", sa.String(32), nullable=False),
        sa.Column("old_lat", sa.Float()),
        sa.Column("old_lon", sa.Float()),
        sa.Column("new_lat", sa.Float(), nullable=False),
        sa.Column("new_lon", sa.Float(), nullable=False),
        sa.Column("accuracy_m", sa.Float(), nullable=False),
        sa.Column("received_at", timestamp, nullable=False),
        sa.Column("client_uuid", sa.String(36), nullable=False),
        sa.Column("updated_at", timestamp, nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("deleted_at", timestamp),
    )
    for name in ("client_uuid", "household_id", "ward_id", "received_at"):
        op.create_index(f"ix_household_location_updates_{name}", "household_location_updates", [name],
                        unique=name == "client_uuid")


def downgrade():
    op.drop_table("household_location_updates")
    for table in ("households", "children", "illness", "immunisation", "visits"):
        op.drop_index(f"ix_{table}_received_at", table_name=table)
        op.drop_column(table, "received_at")
    op.drop_index("ix_households_client_uuid", table_name="households")
    for name in ("client_uuid", "updated_at", "version", "deleted_at", "geo_accuracy_m",
                 "geo_updated_at", "geo_updated_by", "geo_update_reason"):
        op.drop_column("households", name)
    for name in ("mother_name", "father_or_guardian_name", "caregiver_phone", "mcp_card_verified",
                 "migrated_on", "migration_reason"):
        op.drop_column("children", name)
