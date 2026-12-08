import recoveryThresholds from "../../../config/recovery_thresholds.json" with { type: "json" };

/**
 * Shared client-side thresholds mirroring config/thresholds.yaml (Part 2)
 * and adding Part 3 constants (Kalman filter, EWMA, Split Conformal, Poochhiye).
 */
export const THRESHOLDS = Object.freeze({
  recovery: Object.freeze(recoveryThresholds),
  cluster: Object.freeze({
    rate_min: 0.15,
    n_min: 5,
    baseline_weeks: 8,
    baseline_multiplier: 1.5,
    co_signal_min: 3,
    clear_rate: 0.12,
    clear_weeks: 2,
    ewma_lambda: 0.3,
  }),
  dq: Object.freeze({
    heaping_min_n: 20,
    heaping_share_max: 0.4,
    bulk_entry_window_s: 60,
    bulk_entry_min: 6,
    backfill_gap_days: 3,
    coaching_min_children: 3,
    min_measurements_for_rate: 20,
  }),
  forecast: Object.freeze({
    min_points: 3,
    min_span_days: 28,
    lookback_days: 120,
    half_life_days: 60,
    max_weeks: 12,
    z_noise_floor: 0.15,
  }),
  kalman: Object.freeze({
    obs_var: 0.04,
    proc_var_z: 1e-4,
    proc_var_v: 1e-6,
    init_vel_var: 1e-3,
    flatline_velocity_threshold: -0.002,
    interval_z_80: 1.28,
    conformal_alpha: 0.1,
  }),
  gps: Object.freeze({
    radius_m: 150,
    near_multiplier: 3,
    max_accuracy_m: 150,
    timeout_s: 5,
    same_household_window_min: 30,
  }),
  impact: Object.freeze({
    min_clean_measurements: 2,
    min_days_between: 21,
  }),
  readiness: Object.freeze({
    dq_flag_rate_support: 0.1,
    training_due_days: 30,
    inactivity_days: 14,
  }),
  thr: Object.freeze({
    stockout_bottleneck_rate: 0.25,
    consecutive_short_deliveries: 2,
  }),
  lethargy: Object.freeze({
    lookback_days: 7,
    min_count_alone: 2,
    muac_danger_cm: 12.5,
  }),
  vaccine: Object.freeze({
    grace_days: 14,
  }),
  whatif: Object.freeze({
    min_delta: 0.05,
  }),
  route: Object.freeze({
    max_visits: 8,
    walk_speed_kmh: 4,
  }),
  poochhiye: Object.freeze({
    similarity_gate: 0.42,
    max_snippets: 2,
  }),
});

export function getThreshold(section, key, fallback = undefined) {
  const val = THRESHOLDS[section]?.[key];
  return val !== undefined ? val : fallback;
}
