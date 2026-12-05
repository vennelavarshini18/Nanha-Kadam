# Nanha Kadam — Canonical Data Schema (`v0.1.0`)

**Schema Version:** `0.1.0`  
**Status:** Draft (awaiting P1 / P2 / P3 / P4 sign-off)  
**Primary Sources:** `backend/app/models/`, `backend/migrations/versions/0002_canonical_schema.py`, `content/schemas/enums.json`, `frontend/src/db/dexie.js`

---

## 1. Global Rules & Conventions

- **Prefixed String IDs:** All entity primary keys use prefixed string identifiers (`chd_`, `meas_`, `hh_`, `wrd_`, `vil_`, `usr_`, `fac_`, `ill_`, `vis_`, `note_`, `alrt_`, `act_`, `ref_`, `rsn_`, `utt_`, `ping_`, `rev_`, `shr_`, `ply_`, `mov_`).
- **Timestamps & Timezones:** Store all timestamps in **UTC** (`DateTime(timezone=True)`); render in **IST** (`Asia/Kolkata`) on UI.
- **Derived Age:** Store `dob` on `children`; derive `age_days` / `age_months` at measurement or evaluation time (`asof` date).
- **1-Decimal Units:** Round `weight_kg`, `len_ht_cm`, `muac_cm`, and `birth_wt_kg` to 1 decimal place.
- **Hindi Display Columns:** All Hindi display text columns end with `_hi`. Application logic, queries, and rules must **only** use canonical enum codes, never Hindi strings.
- **Scripted & Practice Isolation:** Rows with `is_scripted = true` or `is_practice = true` are excluded from all aggregate ward/sector metrics and ML training/evaluation.
- **Sync Metadata (`[sync]` tables):** Every `[sync]` table (`children`, `measurements`, `attendance`, `illness`, `immunisation`, `visits`, `asha_notes`, `actions`, `referrals`) carries:
  - `client_uuid` (`String(36)`, unique, indexed, NOT NULL)
  - `updated_at` (`DateTime(timezone=True)`, UTC, NOT NULL)
  - `version` (`Integer`, `>= 1`, NOT NULL, default `1`)
  - `deleted_at` (`DateTime(timezone=True)`, UTC, nullable — soft-delete tombstone)
- **Hidden Truth Isolation:** `data/synth/hidden_truth/truth.parquet` is **strictly offline analytical-only** and must never be loaded into the application database or Dexie.

---

## 2. Canonical Enums (`content/schemas/enums.json`)

| Enum | Allowed Values |
|---|---|
| `role` | `AWW`, `MUKHYA_SEVIKA`, `ADMIN` |
| `sex` | `M`, `F` |
| `tier` | `GREEN`, `YELLOW`, `RED` |
| `l1_class` | `NORMAL`, `MAM`, `SAM` |
| `l2_flags` | `FLATLINE`, `SILENT_DROPOFF`, `MISSED_VACCINE`, `HCM_DROPOFF` |
| `meas_type` | `LENGTH`, `HEIGHT` |
| `entry_method` | `VOICE`, `TYPED` |
| `thr_miss_reason` | `STOCKOUT`, `FAMILY_ABSENT`, `MIGRATED`, `UNKNOWN` |
| `illness_type` | `FEVER`, `DIARRHOEA`, `COUGH`, `VOMITING`, `LETHARGY` |
| `immunisation_status` | `PENDING`, `GIVEN`, `OVERDUE` |
| `visit_type` | `HOME_VISIT`, `FOLLOW_UP`, `NRC_CHECK` |
| `gps_status` | `VERIFIED`, `WEAK`, `UNVERIFIED` |
| `action_status` | `OPEN`, `DONE`, `RE_MEASURED`, `ESCALATED` |
| `referral_status` | `GENERATED`, `SENT`, `ADMITTED`, `DISCHARGED` |
| `training_status` | `NOT_STARTED`, `IN_PROGRESS`, `COMPLETED` |

---

## 3. Sync Conflict-Resolution Rules

1. **Last-Write-Wins (LWW):** Compare `version` first; the higher `version` wins. If `version` is equal, compare UTC `updated_at`; the later timestamp wins.
2. **Soft Deletes:** Deletions set `deleted_at` to a UTC timestamp and increment `version` rather than hard-deleting rows, so offline clients converge cleanly.
3. **Dexie Mirror:** `frontend/src/db/dexie.js` mirrors all `[sync]` tables, read-only reference/cache stores (`ward`, `users`, `centre_day`, `thr`, `risk`, `risk_reasons`), `sync_queue`, and `meta` (`schema_version = "0.1.0"`).

---

## 4. Data Dictionary

### 4.1 Metadata Table
| Table | Column | Type | Key / Constraint | Nullable | Description |
|---|---|---|---|---|---|
| `schema_meta` | `key` | `String(64)` | PK | No | Metadata key (e.g. `schema_version`) |
| `schema_meta` | `value` | `String(255)` | | No | Metadata value (e.g. `0.1.0`) |
| `schema_meta` | `applied_at` | `DateTime(tz)` | | No | UTC timestamp when applied |

### 4.2 Core Village & Operational Tables

- **`village`**: `village_id` (PK, `String(64)`), `name` (`String(120)`, NOT NULL), `name_hi` (`String(120)`), `block` (`String(120)`, NOT NULL), `district` (`String(120)`, NOT NULL), `state` (`String(120)`, NOT NULL), `lat` (`Float`), `lng` (`Float`).
- **`ward`**: `ward_id` (PK, `String(64)`), `village_id` (FK `village.village_id`, NOT NULL, idx), `ward_no` (`Integer`, NOT NULL), `name` (`String(120)`), `name_hi` (`String(120)`), `is_hero` (`Boolean`, NOT NULL), `awc_code` (`String(64)`), `aww_user_id` (`String(64)`).
- **`users`**: `user_id` (PK, `String(64)`), `role` (`role` enum, NOT NULL), `ward_id` (FK `ward.ward_id`, nullable, idx), `name` (`String(120)`, NOT NULL), `name_hi` (`String(120)`), `joined_on` (`Date`), `training_status` (`training_status` enum, NOT NULL), `badge_on` (`Boolean`, NOT NULL), `abhyas_completed` (`Boolean`), `phone_masked` (`String(32)`).
- **`facility`**: `facility_id` (PK, `String(64)`), `type` (`String(32)`, NOT NULL), `name` (`String(120)`, NOT NULL), `name_hi` (`String(120)`), `ward_id` (FK `ward.ward_id`, idx), `village_id` (FK `village.village_id`, idx), `capacity_beds` (`Integer`), `lat` (`Float`), `lng` (`Float`).
- **`households`**: `household_id` (PK, `String(64)`), `ward_id` (FK `ward.ward_id`, NOT NULL, idx), `lat` (`Float`), `lng` (`Float`), `wealth_q` (`Integer`, NOT NULL), `mother_edu` (`String(64)`), `water_src` (`String(64)`), `sanitation` (`String(64)`), `migrant_flag` (`Boolean`, NOT NULL), `head_name` (`String(120)`), `head_name_hi` (`String(120)`), `bpl_card` (`Boolean`), `created_at` (`DateTime(tz)`).
- **`children` `[sync]`**: `child_id` (PK, `String(64)`), `household_id` (FK `households.household_id`, NOT NULL, idx), `ward_id` (FK `ward.ward_id`, NOT NULL, idx), `name` (`String(120)`), `name_hi` (`String(120)`), `dob` (`Date`, NOT NULL), `sex` (`sex` enum, NOT NULL), `birth_wt_kg` (`Float`), `lbw` (`Boolean`, NOT NULL), `ebf_months` (`Integer`), `comp_feed_start_m` (`Integer`), `migrant_flag` (`Boolean`), `is_scripted` (`Boolean`, NOT NULL), `is_practice` (`Boolean`, NOT NULL), `synth_batch` (`String(64)`), `enrolled_at` (`DateTime(tz)`), `status` (`String(32)`) + `SyncMixin`.
- **`centre_day`**: `ward_id` (PK, FK `ward.ward_id`), `date` (PK, `Date`), `centre_day_id` (`String(64)`, unique), `open` (`Boolean`, NOT NULL), `hcm_planned` (`Integer`), `hcm_served` (`Integer`), `closed_reason` (`String(120)`).
- **`measurements` `[sync]`**: `meas_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `ward_id` (FK `ward.ward_id`, idx), `month_idx` (`Integer`), `date` (`Date`, NOT NULL, idx), `measured_at` (`DateTime(tz)`), `age_days` (`Integer`, NOT NULL), `age_months` (`Float`), `weight_kg` (`Float`, NOT NULL, `1.0–35.0`), `len_ht_cm` (`Float`, NOT NULL, `40.0–130.0`), `meas_type` (`meas_type` enum, NOT NULL), `muac_cm` (`Float`, `7.0–25.0`), `oedema` (`Boolean`, NOT NULL), `z_wfh` (`Float`), `z_wfa` (`Float`), `z_hfa` (`Float`), `z_muac` (`Float`), `l1_class` (`l1_class` enum), `tier` (`tier` enum), `is_scripted` (`Boolean`, NOT NULL), `is_practice` (`Boolean`, NOT NULL) + `SyncMixin`.
- **`measurement_audit`**: `meas_id` (PK, FK `measurements.meas_id`), `entered_by` (FK `users.user_id`, NOT NULL, idx), `entered_at` (`DateTime(tz)`, NOT NULL), `entry_method` (`entry_method` enum, NOT NULL), `device_id` (`String(64)`), `edited_from` (`Text`), `guardian_msg` (`Text`), `accepted` (`Boolean`, NOT NULL).
- **`attendance` `[sync]`**: `child_id` (PK, FK `children.child_id`), `date` (PK, `Date`), `attendance_id` (`String(64)`, unique), `ward_id` (FK `ward.ward_id`, idx), `centre_day_id` (`String(64)`), `present` (`Boolean`, NOT NULL), `hcm_taken` (`Boolean`, NOT NULL), `lethargic` (`Boolean`, NOT NULL) + `SyncMixin`.
- **`thr`**: `child_id` (PK, FK `children.child_id`), `period` (PK, `String(16)`), `thr_id` (`String(64)`, unique), `ward_id` (FK `ward.ward_id`, idx), `month_idx` (`Integer`), `entitled` (`Boolean`, NOT NULL), `collected` (`Boolean`, NOT NULL), `collected_on` (`Date`), `packets_given` (`Integer`), `miss_reason` (`thr_miss_reason` enum).
- **`thr_stock`**: `ward_id` (PK, FK `ward.ward_id`), `month` (PK, `String(16)`), `stock_id` (`String(64)`, unique), `month_idx` (`Integer`), `opening_packets` (`Integer`), `received` (`Integer`, NOT NULL), `issued` (`Integer`, NOT NULL), `closing_packets` (`Integer`), `stockout_days` (`Integer`, NOT NULL), `stockout_flag` (`Boolean`).
- **`illness` `[sync]`**: `ill_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `ward_id` (FK `ward.ward_id`, idx), `month_idx` (`Integer`), `start` (`Date`, NOT NULL), `end` (`Date`), `duration_days` (`Integer`), `type` (`illness_type` enum, NOT NULL), `severity` (`String(32)`, NOT NULL), `source` (`String(32)`), `treated` (`Boolean`) + `SyncMixin`.
- **`immunisation` `[sync]`**: `child_id` (PK, FK `children.child_id`), `vaccine` (PK, `String(32)`), `imm_id` (`String(64)`, unique), `ward_id` (FK `ward.ward_id`, idx), `dose_name` (`String(64)`), `due_age_months` (`Integer`), `due` (`Date`, NOT NULL), `given` (`Date`), `status` (`immunisation_status` enum, NOT NULL) + `SyncMixin`.
- **`visits` `[sync]`**: `visit_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `ward_id` (FK `ward.ward_id`, idx), `user_id` (FK `users.user_id`, idx), `planned` (`Date`, NOT NULL), `actual` (`Date`), `type` (`visit_type` enum, NOT NULL), `lat` (`Float`), `lng` (`Float`), `dist_m` (`Float`), `gps_status` (`gps_status` enum), `outcome` (`String(64)`) + `SyncMixin`.
- **`asha_notes` `[sync]`**: `note_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `ward_id` (FK `ward.ward_id`, idx), `date` (`Date`, NOT NULL), `author` (FK `users.user_id`, NOT NULL, idx), `note_type` (`String(32)`), `text_hi` (`Text`, NOT NULL), `tags` (`JSON`) + `SyncMixin`.
- **`alerts`**: `alert_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `created` (`DateTime(tz)`, NOT NULL), `type` (`String(32)`, NOT NULL), `tier` (`tier` enum, NOT NULL), `acknowledged_at` (`DateTime(tz)`), `escalated_to` (FK `users.user_id`).
- **`actions` `[sync]`**: `action_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `created` (`DateTime(tz)`, NOT NULL), `trigger` (`String(64)`, NOT NULL), `tier` (`tier` enum, NOT NULL), `action_code` (`String(64)`, NOT NULL), `due` (`Date`, NOT NULL), `status` (`action_status` enum, NOT NULL), `resolved_at` (`DateTime(tz)`) + `SyncMixin`.
- **`referrals` `[sync]`**: `ref_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `ward_id` (FK `ward.ward_id`, idx), `facility_id` (FK `facility.facility_id`, idx), `created` (`DateTime(tz)`, NOT NULL), `criteria` (`String(120)`, NOT NULL), `status` (`referral_status` enum, NOT NULL), `admitted_on` (`Date`), `discharged_on` (`Date`) + `SyncMixin`.
- **`risk`**: `child_id` (PK, FK `children.child_id`), `asof` (PK, `Date`), `l1_class` (`l1_class` enum, NOT NULL), `l2_flags` (`JSON` list of `l2_flags`, NOT NULL), `p30` (`Float`, NOT NULL), `p60` (`Float`, NOT NULL), `tier` (`tier` enum, NOT NULL), `action_code` (`String(64)`, NOT NULL).
- **`risk_reasons`**: `reason_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `asof` (`Date`, NOT NULL, idx), `feature` (`String(64)`, NOT NULL), `contribution` (`Float`, NOT NULL), `reason_code` (`String(64)`, NOT NULL).
- **`training_progress`**: `user_id` (PK, FK `users.user_id`), `module` (PK, `String(64)`), `attempt` (PK, `Integer`), `training_id` (`String(64)`, unique), `ward_id` (FK `ward.ward_id`, idx), `module_name` (`String(120)`), `status` (`training_status` enum), `score` (`Float`, NOT NULL), `completed_on` (`DateTime(tz)`).

### 4.3 Hero-Ward (Ward 3) Tables
- **`voice_log`**: `utt_id` (PK, `String(64)`), `user_id` (FK `users.user_id`, NOT NULL, idx), `ts` (`DateTime(tz)`, NOT NULL), `transcript_hi` (`Text`, NOT NULL), `asr_conf` (`Float`, NOT NULL), `extracted_json` (`JSON` matching `voice_extraction.schema.json`, NOT NULL), `confirmed` (`Boolean`, NOT NULL), `corrected_fields` (`JSON`).
- **`gps_pings`**: `ping_id` (PK, `String(64)`), `visit_id` (FK `visits.visit_id`, NOT NULL, idx), `ts` (`DateTime(tz)`, NOT NULL), `lat` (`Float`, NOT NULL), `lng` (`Float`, NOT NULL), `accuracy_m` (`Float`, NOT NULL).
- **`referral_events`**: `event_id` (PK, `String(64)`), `ref_id` (FK `referrals.ref_id`, NOT NULL, idx), `ts` (`DateTime(tz)`, NOT NULL), `status` (`referral_status` enum, NOT NULL), `actor` (`String(64)`, NOT NULL).
- **`shares`**: `share_id` (PK, `String(64)`), `ref_id` (FK `referrals.ref_id`, NOT NULL, idx), `channel` (`String(32)`, NOT NULL), `ts` (`DateTime(tz)`, NOT NULL), `recipient_role` (`String(32)`, NOT NULL).
- **`counselling_plays`**: `play_id` (PK, `String(64)`), `child_id` (FK `children.child_id`, NOT NULL, idx), `audio_id` (`String(64)`, NOT NULL), `ts` (`DateTime(tz)`, NOT NULL), `completed` (`Boolean`, NOT NULL).
- **`thr_movement`**: `move_id` (PK, `String(64)`), `ward_id` (FK `ward.ward_id`, NOT NULL, idx), `date` (`Date`, NOT NULL), `qty` (`Integer`, NOT NULL), `type` (`String(32)`, NOT NULL).
- **`risk_snapshot_weekly`**: `child_id` (PK, FK `children.child_id`), `week` (PK, `String(16)`), `tier` (`tier` enum, NOT NULL), `l2_flags` (`JSON`, NOT NULL).

### 4.4 Derived Supervisor Tables
- **`ward_metrics_weekly`**: `ward_id` (PK, FK `ward.ward_id`), `week` (PK, `String(16)`), `drift_rate` (`Float`, NOT NULL), `drift_n` (`Integer`, NOT NULL), `cluster_flag` (`Boolean`, NOT NULL), `thr_uptake` (`Float`, NOT NULL), `dq_flags` (`JSON`, NOT NULL).
- **`worker_impact_monthly`**: `user_id` (PK, FK `users.user_id`), `month` (PK, `String(16)`), `yellow_to_green` (`Integer`, NOT NULL), `on_time_actions` (`Integer`, NOT NULL).

### 4.5 Offline Analytical-Only Parquet Tables (Never Loaded into App DB or Dexie)
- **`data/synth/hidden_truth/truth.parquet`**: `cohort` (`String`), `child_id` (`String`), `month` (`Int64`), `true_wfh_z` (`Float64`), `true_weight` (`Float64`), `archetype` (`String`).
- **`data/synth/errors.parquet`**: `error_id` (`String`), `meas_id` (`String`), `child_id` (`String`), `ward_id` (`String`), `error_type` (`String`), `field` (`String`), `clean_value` (`String`), `corrupted_value` (`String`), `entered_at` (`String`).
- **`ml/features.parquet`**: Child-month feature table (`52,000` rows, `34` columns; zero hidden-truth columns):
  - Keys/Split: `child_id` (`String`), `ward_id` (`String`), `month` (`Int64`), `split` (`train` | `test`).
  - Demographics/Context: `age_days` (`Int64`), `sex` (`String`), `lbw` (`Boolean`), `migrant_flag` (`Boolean`), `wealth_quintile` (`Int64`), `sanitation_improved` (`Boolean`), `water_safe` (`Boolean`), `bpl_card` (`Boolean`), `season` (`String`).
  - Anthropometry/Drift: `weight_kg` (`Float64`), `len_ht_cm` (`Float64`), `muac_cm` (`Float64`), `oedema` (`Boolean`), `z_wfh` (`Float64`), `z_wfa` (`Float64`), `z_hfa` (`Float64`), `wt_gain_1m` (`Float64`), `wt_gain_2m` (`Float64`), `z_wfh_delta_1m` (`Float64`), `flatline_2m` (`Boolean`).
  - Signals: `thr_missed_streak_family` (`Int64`), `hcm_attendance_rate` (`Float64`), `hcm_missed_streak` (`Int64`), `diarrhoea_14d` (`Boolean`), `fever_14d` (`Boolean`), `illness_count_60d` (`Int64`), `vaccines_overdue_cnt` (`Int64`).
  - Labels/State: `is_currently_green_t` (`Boolean`), `y_mam_sam_30d` (`Int64`), `y_mam_sam_60d` (`Int64`).
- **`ml/baseline.parquet`**: WHO-only baseline on the exact `test` split (`12,000` rows, `7` columns): `child_id` (`String`), `month` (`Int64`), `l1_class` (`NORMAL` | `MAM` | `SAM`), `pred_mam_sam_who` (`Int64`), `y_mam_sam_30d` (`Int64`), `y_mam_sam_60d` (`Int64`), `is_currently_green_t` (`Boolean`).

---

## 5. Change-Control Log

| Version | Date | Author | Change | Affected Roles | Sign-Off: P1 / P2 / P3 |
|---|---|---|---|---|---|
| `0.1.0` | 2026-12-05 | P2 (Schema Generation) | Initial canonical schema, enums, Pydantic/OpenAPI contracts, Alembic `0002_canonical_schema`, Dexie v2 mirror | P1, P2, P3, P4 | Pending: P1 [ ] / P2 [ ] / P3 [ ] / P4 [ ] |
