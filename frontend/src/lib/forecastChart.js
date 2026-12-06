import { isFeatureEnabled } from "./features.js";
import { kalmanTrajectory } from "./kalmanGrowth.js";
import { sliceIsoDate } from "./riskEngine.js";
import { THRESHOLDS } from "./thresholds.js";

/**
 * Pure Z-score & 80% forecast band builder for GrowthChart (SVG / unit tests).
 */
export function buildZScoreForecastSeries({
  measurements = [],
  kalman = null,
  forecast = null,
  asof = "2026-10-15",
} = {}) {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";
  const clean = [...(measurements || [])]
    .filter((m) => {
      if (!m || m.deleted_at || m.dq_flagged) return false;
      if (typeof m.z_wfh !== "number" || !Number.isFinite(m.z_wfh)) return false;
      const dt = sliceIsoDate(m.date || m.measured_at);
      return !dt || dt <= asofStr;
    })
    .sort((a, b) =>
      String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
    )
    .slice(-8);

  if (clean.length === 0) {
    return {
      observed: [],
      filtered: [],
      projection: [],
      yMin: -3.5,
      yMax: 0.5,
      hasProjection: false,
    };
  }

  const t0Ms = Date.parse(`${sliceIsoDate(clean[0].date || clean[0].measured_at)}T00:00:00Z`) || 0;
  const daysArr = clean.map((m) => {
    const ms = Date.parse(`${sliceIsoDate(m.date || m.measured_at)}T00:00:00Z`);
    return Number.isFinite(ms) ? Math.max(0, (ms - t0Ms) / 86400000) : 0;
  });
  const zArr = clean.map((m) => Number(m.z_wfh));

  const kalmanEnabled = isFeatureEnabled("kalman_growth", false);
  const observed = clean.map((m, i) => ({
    idx: i,
    date: sliceIsoDate(m.date || m.measured_at) || "",
    days: daysArr[i],
    z: Number(zArr[i].toFixed(2)),
  }));

  const filtered = [];
  if (kalmanEnabled) {
    for (let i = 0; i < clean.length; i++) {
      const kf = kalmanTrajectory(daysArr.slice(0, i + 1), zArr.slice(0, i + 1));
      if (kf) {
        filtered.push({
          idx: i,
          date: observed[i].date,
          days: daysArr[i],
          z: Number(kf.z_filtered.toFixed(2)),
        });
      }
    }
  }

  const projection = [];
  const forecastEnabled = isFeatureEnabled("forecast", true);
  if (forecastEnabled && forecast && typeof forecast.weeksHigh === "number") {
    const startZ =
      filtered.length > 0
        ? filtered[filtered.length - 1].z
        : kalman?.z_filtered ?? observed[observed.length - 1].z;
    const targetZ = forecast.target === "SAM" ? -3.0 : -2.0;
    const midWeeks = Math.max(1, ((forecast.weeksLow || 1) + (forecast.weeksHigh || 2)) / 2);

    const vCenter =
      typeof kalman?.velocity_per_day === "number" && kalman.velocity_per_day < 0
        ? kalman.velocity_per_day
        : (targetZ - startZ) / (midWeeks * 7);

    const z80 = THRESHOLDS.kalman.interval_z_80 ?? 1.28;
    const vSteep =
      typeof kalman?.velocity_per_day === "number" && typeof kalman?.velocity_std === "number"
        ? Math.min(-1e-6, kalman.velocity_per_day - z80 * kalman.velocity_std)
        : (targetZ - startZ) / (Math.max(1, forecast.weeksLow || 1) * 7);
    const vGentle =
      typeof kalman?.velocity_per_day === "number" && typeof kalman?.velocity_std === "number"
        ? kalman.velocity_per_day + z80 * kalman.velocity_std
        : (targetZ - startZ) / (Math.max(1, forecast.weeksHigh || 2) * 7);

    const horizonWeeks = Math.max(2, Math.min(THRESHOLDS.forecast.max_weeks || 12, forecast.weeksHigh));
    const steps = Math.min(6, Math.max(2, horizonWeeks));
    const lastDays = daysArr[daysArr.length - 1];

    for (let s = 0; s <= steps; s++) {
      const wk = (horizonWeeks * s) / steps;
      const dt = wk * 7;
      const center = Number(Math.max(-3.6, Math.min(2.5, startZ + vCenter * dt)).toFixed(2));
      const low = Number(Math.max(-3.8, Math.min(2.5, startZ + vSteep * dt)).toFixed(2));
      const high = Number(Math.max(-3.6, Math.min(2.5, startZ + vGentle * dt)).toFixed(2));
      projection.push({
        weekOffset: Number(wk.toFixed(1)),
        days: lastDays + dt,
        zCenter: center,
        zLow: Math.min(low, high),
        zHigh: Math.max(low, high),
      });
    }
  }

  const allZ = [
    -3.2,
    0.2,
    ...observed.map((o) => o.z),
    ...filtered.map((f) => f.z),
    ...projection.flatMap((p) => [p.zLow, p.zCenter, p.zHigh]),
  ];
  const yMin = Number((Math.min(...allZ) - 0.25).toFixed(2));
  const yMax = Number((Math.max(...allZ) + 0.25).toFixed(2));

  return {
    observed,
    filtered,
    projection,
    yMin,
    yMax,
    hasProjection: projection.length >= 2,
  };
}
