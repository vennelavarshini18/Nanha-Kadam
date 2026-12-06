"""f3_vaccines: additive source and recorded_by columns on immunisation

Revision ID: 0003_f3_vaccines
Revises: 0002_canonical_schema
Create Date: 2026-12-06 21:30:00.000000
"""
from alembic import op
import sqlalchemy as sa

revision = "0003_f3_vaccines"
down_revision = "0002_canonical_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("immunisation", sa.Column("source", sa.String(length=32), nullable=True))
    op.add_column("immunisation", sa.Column("recorded_by", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("immunisation", "recorded_by")
    op.drop_column("immunisation", "source")
