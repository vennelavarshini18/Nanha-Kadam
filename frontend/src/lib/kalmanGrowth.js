import { getThreshold, THRESHOLDS } from "./thresholds.js";

/**
 * Standard normal error function approximation (Abramowitz & Stegun 7.1.26, max err ~1.5e-7).
 */
function erfApprox(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const y =
    1.0 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normalCdf(x) {
  if (!Number.isFinite(x)) return x < 0 ? 0 : 1;
  return 0.5 * (1.0 + erfApprox(x / Math.SQRT2));
}

/**
 * 1D Local-Linear Kalman Trajectory Filter tracking latent state x = [z, v]^T
 * where z is WHZ z-score and v is growth velocity in z-units/day.
 * Mirrors Part 3 Section 2A (kalman_trajectory).
 */
export function kalmanTrajectory(datesDays, zObs, opts = {}) {
  if (!Array.isArray(datesDays) || !Array.isArray(zObs) || zObs.length === 0 || datesDays.length !== zObs.length) {
    return null;
  }

  const obsVar = Number(opts.obs_var ?? getThreshold("kalman", "obs_var", 0.04));
  const procVarZ = Number(opts.proc_var_z ?? getThreshold("kalman", "proc_var_z", 1e-4));
  const procVarV = Number(opts.proc_var_v ?? getThreshold("kalman", "proc_var_v", 1e-6));
  const initVelVar = Number(opts.init_vel_var ?? getThreshold("kalman", "init_vel_var", 1e-3));
  const flatlineThresh = Number(
    opts.flatline_velocity_threshold ??
      getThreshold("kalman", "flatline_velocity_threshold", -0.002),
  );

  // Initial state x = [z_obs[0], 0]^T and P = diag([obs_var, init_vel_var])
  let z = Number(zObs[0]);
  let v = 0.0;
  let p00 = obsVar;
  let p01 = 0.0;
  let p10 = 0.0;
  let p11 = initVelVar;

  for (let i = 1; i < zObs.length; i++) {
    const dt = Math.max(Number(datesDays[i]) - Number(datesDays[i - 1]), 1.0);

    // Predict: x^- = F x, P^- = F P F^T + Q
    const zPred = z + dt * v;
    const vPred = v;

    const pPred00 = p00 + dt * (p01 + p10) + dt * dt * p11 + procVarZ * dt;
    const pPred01 = p01 + dt * p11;
    const pPred10 = p10 + dt * p11;
    const pPred11 = p11 + procVarV * dt;

    // Update: H = [1, 0]
    const y = Number(zObs[i]) - zPred;
    const S = pPred00 + obsVar;
    const k0 = pPred00 / S;
    const k1 = pPred10 / S;

    z = zPred + k0 * y;
    v = vPred + k1 * y;

    // P = (I - K H) P^-
    p00 = (1.0 - k0) * pPred00;
    p01 = (1.0 - k0) * pPred01;
    p10 = pPred10 - k1 * pPred00;
    p11 = Math.max(0.0, pPred11 - k1 * pPred01);
  }

  const zStd = Math.sqrt(Math.max(0.0, p00));
  const vStd = Math.sqrt(Math.max(0.0, p11));
  const flatlineProb =
    vStd > 1e-12
      ? normalCdf((flatlineThresh - v) / vStd)
      : v < flatlineThresh
        ? 1.0
        : 0.0;

  return {
    z_filtered: z,
    z_std: zStd,
    z_velocity_cov: p01,
    velocity_per_day: v,
    velocity_std: vStd,
    flatline_prob: Number(Math.max(0, Math.min(1, flatlineProb)).toFixed(4)),
  };
}

function parseCleanZPoints(measurements = [], asof = "2026-10-15", lookbackDays = THRESHOLDS.forecast.lookback_days) {
  const asofMs = Date.parse(`${String(asof).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(asofMs)) return [];

  return (measurements || [])
    .filter(
      (m) =>
        !m.deleted_at &&
        !m.dq_flagged &&
        typeof m.z_wfh === "number" &&
        Number.isFinite(m.z_wfh),
    )
    .map((m) => {
      const dtStr = String(m.date || m.measured_at || "").slice(0, 10);
      const ms = Date.parse(`${dtStr}T00:00:00Z`);
      const daysFromAsof = (ms - asofMs) / 86400000;
      return { ms, daysFromAsof, z: Number(m.z_wfh) };
    })
    .filter((p) => Number.isFinite(p.ms) && p.daysFromAsof <= 0 && -p.daysFromAsof <= lookbackDays)
    .sort((a, b) => a.ms - b.ms);
}

/** Compare a proposed reading to the forecast before updating the filter. */
export function assessGrowthReading(measurements, asof, observedZ) {
  if (!Number.isFinite(observedZ)) return null;
  const points = parseCleanZPoints(measurements, asof).filter((point) => point.daysFromAsof < 0);
  const distinct = Array.from(new Map(points.map((point) => [point.ms, point])).values());
  if (distinct.length < 3) return null;
  const last = distinct.at(-1);
  const days = -last.daysFromAsof;
  const state = kalmanTrajectory(distinct.map((p) => p.daysFromAsof), distinct.map((p) => p.z));
  const expected = state.z_filtered + days * state.velocity_per_day;
  const variance = state.z_std ** 2 + 2 * days * state.z_velocity_cov
    + days ** 2 * state.velocity_std ** 2 + days * getThreshold("kalman", "proc_var_z", 1e-4)
    + getThreshold("kalman", "obs_var", 0.04);
  const predictionStd = Math.sqrt(variance);
  const recheckDelta = 3 * predictionStd;
  const innovation = (observedZ - expected) / predictionStd;
  return { expected, observedZ, innovation, recheckDelta, needsRecheck: Math.abs(innovation) >= 3 };
}

/**
 * Evaluate Kalman state on clean measurement history up to `asof`.
 */
export function evaluateKalmanGrowth(measurements = [], asof = "2026-10-15", opts = {}) {
  const lookbackDays = opts.lookback_days ?? THRESHOLDS.forecast.lookback_days;
  const pts = parseCleanZPoints(measurements, asof, lookbackDays);
  if (pts.length === 0) return null;

  const t0 = pts[0].ms;
  const datesDays = pts.map((p) => (p.ms - t0) / 86400000);
  const zObs = pts.map((p) => p.z);
  const res = kalmanTrajectory(datesDays, zObs, opts);
  if (!res) return null;

  return {
    ...res,
    n_points: pts.length,
    span_days: Math.round((pts[pts.length - 1].ms - pts[0].ms) / 86400000),
  };
}

/**
 * Kalman 80% uncertainty trajectory forecast to MAM (-2.0) or SAM (-3.0).
 * Informational only — never mutates L1 tier.
 */
export function computeKalmanForecast(measurements = [], asof = "2026-10-15", opts = {}) {
  const minPoints = opts.min_points ?? THRESHOLDS.forecast.min_points;
  const minSpanDays = opts.min_span_days ?? THRESHOLDS.forecast.min_span_days;
  const maxWeeks = opts.max_weeks ?? THRESHOLDS.forecast.max_weeks;
  const zNoiseFloor = opts.z_noise_floor ?? THRESHOLDS.forecast.z_noise_floor;

  const k = evaluateKalmanGrowth(measurements, asof, opts);
  if (!k || k.n_points < minPoints || k.span_days < minSpanDays) return null;

  const vHat = k.velocity_per_day;
  const zHat = k.z_filtered;
  const vStd = k.velocity_std;

  if (vHat >= -(zNoiseFloor / 28)) return null;

  let target = null;
  let thresholdZ = -2.0;
  if (zHat > -2.0) {
    target = "MAM";
    thresholdZ = -2.0;
  } else if (zHat > -3.0) {
    target = "SAM";
    thresholdZ = -3.0;
  } else {
    return null;
  }

  const weeksMid = (thresholdZ - zHat) / (vHat * 7);
  if (!Number.isFinite(weeksMid) || weeksMid <= 0 || weeksMid > maxWeeks) return null;

  // 80% normal quantile: v_hat ± 1.28 * v_std
  const z80 = 1.28;
  const vSteep = Math.min(-1e-6, vHat - z80 * vStd);
  const vGentle = vHat + z80 * vStd;
  const weeksLoRaw = (thresholdZ - zHat) / (vSteep * 7);
  const weeksHiRaw =
    vGentle < -1e-6 ? (thresholdZ - zHat) / (vGentle * 7) : weeksMid * 1.35;

  const weeksLow = Math.max(1, Math.min(maxWeeks, Math.floor(weeksLoRaw)));
  const weeksHigh = Math.max(weeksLow, Math.min(maxWeeks, Math.ceil(weeksHiRaw)));

  return {
    target,
    weeksLow,
    weeksHigh,
    nPoints: k.n_points,
    zFiltered: Number(zHat.toFixed(4)),
    velocityPerDay: Number(vHat.toFixed(6)),
    velocityStd: Number(vStd.toFixed(6)),
    flatlineProb: k.flatline_prob,
    method: "kalman",
  };
}

/**
 * Finite-sample Split Conformal quantile q_hat on non-conformity scores |y_i - p_i|.
 */
export function calibrateConformalQuantile(
  nonConformityScores = [],
  alpha = THRESHOLDS.kalman.conformal_alpha,
) {
  const valid = (nonConformityScores || [])
    .map(Number)
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  const n = valid.length;
  if (n === 0) return 0.08;

  const rank = Math.min(n, Math.max(1, Math.ceil((n + 1) * (1 - alpha))));
  return Number(valid[rank - 1].toFixed(4));
}

export function conformalInterval(p, qHat = 0.08) {
  const prob = Number.isFinite(Number(p)) ? Number(p) : 0;
  const q = Number.isFinite(Number(qHat)) ? Math.max(0, Number(qHat)) : 0.08;
  return {
    low: Number(Math.max(0, prob - q).toFixed(4)),
    high: Number(Math.min(1, prob + q).toFixed(4)),
    q: Number(q.toFixed(4)),
  };
}
