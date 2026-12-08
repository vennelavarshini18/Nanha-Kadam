"""Add the missing ORM tables and columns to the migrated schema."""

from alembic import context, op
import sqlalchemy as sa


revision = "0005_orm_schema_alignment"
down_revision = "0004_remaining_features"
branch_labels = None
depends_on = None


# Older demo databases could populate ORM objects before running this migration.
def _create_missing_table(name, *columns):
    if context.is_offline_mode() or not sa.inspect(op.get_bind()).has_table(name):
        op.create_table(name, *columns)


def _create_missing_index(name, table, columns, *, unique):
    if context.is_offline_mode() or name not in {i["name"] for i in sa.inspect(op.get_bind()).get_indexes(table)}:
        op.create_index(name, table, columns, unique=unique)


def _add_missing_column(table, column):
    if context.is_offline_mode() or column.name not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}:
        op.add_column(table, column)


def upgrade() -> None:
    _create_missing_table('lactating_mothers',
    sa.Column('id', sa.String(length=64), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('name_hi', sa.String(length=120), nullable=True),
    sa.Column('delivery_date', sa.String(length=32), nullable=False),
    sa.Column('postpartum_days', sa.Integer(), nullable=False),
    sa.Column('delivery_type', sa.String(length=24), nullable=False),
    sa.Column('delivery_place', sa.String(length=24), nullable=False),
    sa.Column('linked_child_id', sa.String(length=64), nullable=True),
    sa.Column('linked_child_name', sa.String(length=120), nullable=True),
    sa.Column('linked_child_age_months', sa.Integer(), nullable=True),
    sa.Column('hb_g_dl', sa.Float(), nullable=False),
    sa.Column('weight_kg', sa.Float(), nullable=False),
    sa.Column('maternal_muac_cm', sa.Float(), nullable=False),
    sa.Column('bp_systolic', sa.Integer(), nullable=False),
    sa.Column('bp_diastolic', sa.Integer(), nullable=False),
    sa.Column('pnc_visits', sa.JSON(), nullable=False),
    sa.Column('early_initiation_1hr', sa.String(length=8), nullable=False),
    sa.Column('ebf_status', sa.String(length=24), nullable=False),
    sa.Column('lactation_issues', sa.JSON(), nullable=False),
    sa.Column('postpartum_ifa_adherent', sa.Boolean(), nullable=False),
    sa.Column('postpartum_calcium_adherent', sa.Boolean(), nullable=False),
    sa.Column('thr_status', sa.String(length=16), nullable=False),
    sa.Column('extra_meal_hydration_counselled', sa.Boolean(), nullable=False),
    sa.Column('danger_signs', sa.JSON(), nullable=False),
    sa.Column('client_uuid', sa.String(length=36), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.PrimaryKeyConstraint('id')
    )
    _create_missing_index(op.f('ix_lactating_mothers_client_uuid'), 'lactating_mothers', ['client_uuid'], unique=True)
    _create_missing_table('pregnant_women',
    sa.Column('id', sa.String(length=64), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('name_hi', sa.String(length=120), nullable=True),
    sa.Column('age', sa.Integer(), nullable=False),
    sa.Column('height_cm', sa.Float(), nullable=False),
    sa.Column('lmp_date', sa.String(length=32), nullable=False),
    sa.Column('edd_date', sa.String(length=32), nullable=False),
    sa.Column('gestational_weeks', sa.Integer(), nullable=False),
    sa.Column('trimester', sa.String(length=8), nullable=False),
    sa.Column('hrp_flags', sa.JSON(), nullable=False),
    sa.Column('weight_history', sa.JSON(), nullable=False),
    sa.Column('monthly_weight_gain_kg', sa.Float(), nullable=False),
    sa.Column('hb_g_dl', sa.Float(), nullable=False),
    sa.Column('bp_systolic', sa.Integer(), nullable=False),
    sa.Column('bp_diastolic', sa.Integer(), nullable=False),
    sa.Column('blood_sugar_mg_dl', sa.Float(), nullable=True),
    sa.Column('anc_visits', sa.JSON(), nullable=False),
    sa.Column('td_vaccine', sa.JSON(), nullable=False),
    sa.Column('ifa_tablets_received', sa.Integer(), nullable=False),
    sa.Column('ifa_adherent', sa.Boolean(), nullable=False),
    sa.Column('calcium_adherent', sa.Boolean(), nullable=False),
    sa.Column('thr_status', sa.String(length=16), nullable=False),
    sa.Column('danger_signs', sa.JSON(), nullable=False),
    sa.Column('delivery_hospital', sa.String(length=120), nullable=False),
    sa.Column('emergency_transport', sa.String(length=32), nullable=False),
    sa.Column('asha_name', sa.String(length=120), nullable=False),
    sa.Column('asha_phone', sa.String(length=32), nullable=False),
    sa.Column('client_uuid', sa.String(length=36), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('version', sa.Integer(), nullable=False),
    sa.Column('deleted_at', sa.DateTime(timezone=True), nullable=True),
    sa.PrimaryKeyConstraint('id')
    )
    _create_missing_index(op.f('ix_pregnant_women_client_uuid'), 'pregnant_women', ['client_uuid'], unique=True)
    _create_missing_table('maternal_beneficiaries',
    sa.Column('id', sa.String(length=64), nullable=False),
    sa.Column('ward_id', sa.String(length=64), nullable=False),
    sa.Column('beneficiary_type', sa.String(length=16), nullable=False),
    sa.Column('category', sa.String(length=32), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('name_hi', sa.String(length=120), nullable=True),
    sa.Column('gestation_or_postpartum_label', sa.String(length=120), nullable=False),
    sa.Column('gestation_or_postpartum_label_hi', sa.String(length=120), nullable=True),
    sa.Column('tier', sa.String(length=16), nullable=False),
    sa.Column('reason_en', sa.Text(), nullable=False),
    sa.Column('reason_hi', sa.Text(), nullable=False),
    sa.Column('anc_pnc_status', sa.String(length=120), nullable=True),
    sa.Column('thr_status', sa.String(length=120), nullable=True),
    sa.ForeignKeyConstraint(['ward_id'], ['ward.ward_id'], ),
    sa.PrimaryKeyConstraint('id')
    )
    _create_missing_index(op.f('ix_maternal_beneficiaries_category'), 'maternal_beneficiaries', ['category'], unique=False)
    _create_missing_index(op.f('ix_maternal_beneficiaries_ward_id'), 'maternal_beneficiaries', ['ward_id'], unique=False)
    _create_missing_table('impact_verification',
    sa.Column('id', sa.String(length=64), nullable=False),
    sa.Column('user_id', sa.String(length=64), nullable=True),
    sa.Column('ward_id', sa.String(length=64), nullable=False),
    sa.Column('month', sa.String(length=16), nullable=False),
    sa.Column('verified_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('verified_by', sa.String(length=64), nullable=False),
    sa.Column('praise_note', sa.Text(), nullable=True),
    sa.ForeignKeyConstraint(['user_id'], ['users.user_id'], ),
    sa.ForeignKeyConstraint(['ward_id'], ['ward.ward_id'], ),
    sa.PrimaryKeyConstraint('id')
    )
    _create_missing_index(op.f('ix_impact_verification_month'), 'impact_verification', ['month'], unique=False)
    _create_missing_index(op.f('ix_impact_verification_user_id'), 'impact_verification', ['user_id'], unique=False)
    _create_missing_index(op.f('ix_impact_verification_ward_id'), 'impact_verification', ['ward_id'], unique=False)
    _add_missing_column('actions', sa.Column('forecast_weeks_low', sa.Float(), nullable=True))
    _add_missing_column('actions', sa.Column('forecast_weeks_high', sa.Float(), nullable=True))
    _add_missing_column('children', sa.Column('session_id', sa.String(length=64), nullable=True))
    _add_missing_column('children', sa.Column('entry_mode', sa.String(length=16), nullable=True))
    _add_missing_column('children', sa.Column('muac_band', sa.String(length=16), nullable=True))
    _create_missing_index(op.f('ix_children_session_id'), 'children', ['session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_children_session_id'), table_name='children')
    op.drop_column('children', 'muac_band')
    op.drop_column('children', 'entry_mode')
    op.drop_column('children', 'session_id')
    op.drop_column('actions', 'forecast_weeks_high')
    op.drop_column('actions', 'forecast_weeks_low')
    op.drop_index(op.f('ix_impact_verification_ward_id'), table_name='impact_verification')
    op.drop_index(op.f('ix_impact_verification_user_id'), table_name='impact_verification')
    op.drop_index(op.f('ix_impact_verification_month'), table_name='impact_verification')
    op.drop_table('impact_verification')
    op.drop_index(op.f('ix_maternal_beneficiaries_ward_id'), table_name='maternal_beneficiaries')
    op.drop_index(op.f('ix_maternal_beneficiaries_category'), table_name='maternal_beneficiaries')
    op.drop_table('maternal_beneficiaries')
    op.drop_index(op.f('ix_pregnant_women_client_uuid'), table_name='pregnant_women')
    op.drop_table('pregnant_women')
    op.drop_index(op.f('ix_lactating_mothers_client_uuid'), table_name='lactating_mothers')
    op.drop_table('lactating_mothers')
