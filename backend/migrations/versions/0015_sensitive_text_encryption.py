"""Widen sensitive text columns to accommodate authenticated ciphertext."""

import sqlalchemy as sa
from alembic import op

revision = "0015_sensitive_text_encryption"
down_revision = "0015_recovery_hysteresis"
branch_labels = None
depends_on = None

COLUMNS = {
    "users": {'name': 120, 'name_hi': 120, 'phone_masked': 32},
    "households": {'head_name': 120, 'head_name_hi': 120},
    "children": {'name': 120, 'name_hi': 120, 'mother_name': 120, 'father_or_guardian_name': 120, 'caregiver_phone': 32, 'migration_reason': 240},
    "actions": {'override_note': 500},
    "referrals": {'criteria': 120},
    "visits": {'outcome': 64},
    "centre_day": {'closed_reason': 120},
    "vhsnd_session": {'scale_label': 32},
    "maternal_beneficiaries": {'name': 120, 'name_hi': 120, 'gestation_or_postpartum_label': 120, 'gestation_or_postpartum_label_hi': 120, 'anc_pnc_status': 120, 'thr_status': 120},
    "pregnant_women": {'name': 120, 'name_hi': 120, 'delivery_hospital': 120, 'emergency_transport': 32, 'asha_name': 120, 'asha_phone': 32},
    "lactating_mothers": {'name': 120, 'name_hi': 120, 'linked_child_name': 120},
    "visit_followup_events": {'task': 240},
}


def upgrade():
    # SQLite already stores unrestricted text in VARCHAR columns. Avoid
    # rebuilding referenced tables on SQLite solely to change affinity labels.
    if op.get_bind().dialect.name == "sqlite":
        return
    for table, columns in COLUMNS.items():
        for column, length in columns.items():
            op.alter_column(table, column, existing_type=sa.String(length), type_=sa.Text())


def downgrade():
    # Widened columns are compatible with earlier schema definitions. Shrinking
    # could truncate ciphertext, so keep the widened types.
    pass
