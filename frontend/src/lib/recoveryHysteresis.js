import messages from "../../../content/recovery_messages.json" with { type: "json" };
import compactModel from "../../../ml/compact_model.json" with { type: "json" };
import { THRESHOLDS } from "./thresholds.js";

const rules = THRESHOLDS.recovery;
const cutoffs = compactModel.thresholds;
const rank = { GREEN: 0, YELLOW: 1, RED: 2 };

export function recoveryDay(value) {
  const text = typeof value === "string" ? value.slice(0, 10) : "";
  const date = new Date(text);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(date.getTime())
    && date.toISOString().slice(0, 10) === text ? text : null;
}

export function recoveryDaysBetween(later, earlier) {
  return (Date.parse(later) - Date.parse(earlier)) / 86400000;
}

export function usableRecoveryRecord(row, childId) {
  return row && !row.deleted_at && !row.dq_flagged && !row.is_practice
    && (!childId || !row.child_id || row.child_id === childId);
}

export function recoveryHistoryRow(measurement, risk) {
  return {
    child_id: measurement.child_id, asof: measurement.date, tier: risk.tier,
    l1_class: risk.l1Class, l2_flags: risk.l2Flags, p30: risk.p30, p60: risk.p60,
    action_code: risk.action.action_code, trigger: risk.trigger, tier_transition: risk.tierTransition,
    source_meas_id: measurement.meas_id, source_measurement_updated_at: measurement.updated_at,
  };
}

function recent(asof, day, windowDays) {
  const age = recoveryDaysBetween(asof, day);
  return age >= 0 && age <= windowDays;
}

function referralEvidence(referrals, asof, redSince) {
  let recentNrc = false;
  let discharged = false;
  for (const row of referrals) {
    const type = String(row.facility_type || row.facility_id || "NRC").toUpperCase();
    const nrc = /(?:^|_)NRC(?:_|$)/.test(type);
    if (!nrc && !/(?:^|_)PHC(?:_|$)/.test(type)) continue;
    const created = recoveryDay(row.created || row.referred_at || row.date);
    if (!created || created > asof) continue;
    const complete = ["DISCHARGED", "COMPLETED"].includes(row.status);
    if (!complete && !["GENERATED", "SENT", "ADMITTED", "ACTIVE", "OPEN"].includes(row.status)) continue;
    const end = complete ? recoveryDay(row.discharged_on || row.status_at || row.updated_at) : null;
    const knownOn = recoveryDay(row.status_at || row.updated_at);
    const activity = recoveryDay(row.admitted_on);
    const validEnd = end && end >= created && (!knownOn || knownOn <= asof)
      && recent(asof, end, rules.post_sam_window_days);
    recentNrc ||= nrc && (recent(asof, created, rules.post_sam_window_days) || validEnd
      || (activity && activity >= created && recent(asof, activity, rules.post_sam_window_days)));
    discharged ||= Boolean(validEnd && (!redSince || end >= redSince));
  }
  return { recentNrc, discharged };
}

function passesReading(visit, tier) {
  if (!usableRecoveryRecord(visit) || !visit.clean || visit.oedema !== false || !Number.isFinite(visit.z_wfh)) return false;
  const red = tier === "RED";
  const muacLimit = red ? rules.red_exit_muac_cm : rules.yellow_exit_muac_cm;
  const zLimit = red ? rules.red_exit_z : rules.yellow_exit_z;
  if (visit.z_wfh < zLimit || (visit.age_months >= 6 && visit.muac_cm != null
    && !(Number.isFinite(visit.muac_cm) && visit.muac_cm >= muacLimit))) return false;
  return red ? !visit.danger && !visit.severe_illness
    : visit.l1_class === "NORMAL" && visit.l2_flags.length === 0 && visit.p30 < cutoffs.p30_yellow;
}

function confirms(current, previous, tier) {
  const days = tier === "RED" ? rules.red_confirm_days : rules.yellow_confirm_days;
  return passesReading(previous, tier)
    && recoveryDaysBetween(current.measured_on, previous.measured_on) >= days
    && Number.isFinite(current.weight_kg) && Number.isFinite(previous.weight_kg)
    && current.weight_kg - previous.weight_kg + 1e-9 >= rules.min_recovery_gain_kg;
}

function result(tier, tierTransition = "STEADY", reason = null, trigger = null) {
  return { tier, tierTransition, recoveryGateReason: reason ? messages[reason] : null, trigger };
}

/** Evaluate the same dated recovery evidence in the browser and on the server. */
export function applyRecoveryHysteresis({
  current, visits = [], risk_history = [], referrals = [], kalman_enabled = false,
}) {
  const asof = current.date;
  const belongs = (row) => usableRecoveryRecord(row, current.child_id);
  const history = risk_history.flatMap((row) => {
    if (!belongs(row) || !Object.hasOwn(rank, row.tier)) return [];
    const day = recoveryDay(row.asof || row.date);
    return day && day <= asof ? [{ ...row, day }] : [];
  }).sort((a, b) => a.day.localeCompare(b.day));
  const cleanVisits = visits.filter((row) => belongs(row) && row.clean && recoveryDay(row.date) && row.date <= asof)
    .sort((a, b) => a.date.localeCompare(b.date));
  const scopedReferrals = referrals.filter(belongs);
  const dangerDays = history.filter((row) => row.l2_flags?.includes("DANGER_SIGN")).map((row) => row.day);
  let prior = null;
  let lastRed = null;
  let redSince = null;
  let yellowSince = null;
  let postSam = false;

  function remember(tier, day, trigger) {
    if (tier === "RED") {
      if (prior !== "RED") redSince = day;
      lastRed = day;
      postSam = true;
    } else if (tier === "YELLOW" && (prior !== "YELLOW" || (!postSam && trigger?.startsWith("POST_SAM")))) {
      yellowSince = day;
      postSam = prior === "RED" || trigger?.startsWith("POST_SAM") || false;
    } else if (tier === "GREEN") {
      postSam = false;
    }
    prior = tier;
  }

  function review(visit, previous) {
    const floor = visit.l1_class === "SAM" ? "RED" : visit.l1_class === "MAM" ? "YELLOW" : "GREEN";
    const base = rank[floor] > rank[visit.tier] ? floor : visit.tier;
    const { recentNrc, discharged } = referralEvidence(scopedReferrals, visit.date, redSince);
    const inWindow = recentNrc || recent(visit.date, lastRed, rules.post_sam_window_days);
    const trendBlocks = (cutoff) => kalman_enabled
      && ((visit.velocity_z ?? 0) < 0 || (visit.p30_upper ?? 0) >= cutoff);

    const withDanger = (reading) => reading && { ...reading, danger: reading.danger || reading.l2_flags.includes("DANGER_SIGN")
      || dangerDays.some((day) => recent(reading.date, day, THRESHOLDS.lethargy.lookback_days)) };
    const clinicalVisit = withDanger(visit);

    if (base === "RED" || (prior && rank[base] > rank[prior])) {
      return result(base, prior && rank[base] > rank[prior] ? "ESCALATED" : "STEADY");
    }
    if (prior === "RED") {
      if (!passesReading(clinicalVisit, "RED")) return result("RED", "HELD_RECOVERY", "red_reading");
      if (trendBlocks(cutoffs.p30_red)) return result("RED", "HELD_RECOVERY", "uncertainty");
      const confirmed = previous?.oedema === true
        ? recoveryDaysBetween(visit.measured_on, previous.measured_on) > 0
        : discharged || confirms(clinicalVisit, withDanger(previous), "RED");
      return confirmed ? result("YELLOW", "STEP_DOWN", "post_sam_monitoring", "POST_SAM_MONITORING")
        : result("RED", "HELD_RECOVERY", "red_confirmation");
    }
    if (base === "YELLOW") {
      return postSam || inWindow ? result("YELLOW", "HELD_RECOVERY", "post_sam_monitoring", "POST_SAM_MONITORING")
        : result("YELLOW");
    }
    if (inWindow) return result("YELLOW", "HELD_RECOVERY", "post_sam_window", "POST_SAM_STEPDOWN");
    if (prior !== "YELLOW") return result("GREEN");
    const monitorTrigger = postSam ? "POST_SAM_MONITORING" : null;
    if (!passesReading(clinicalVisit, "YELLOW")) {
      return result("YELLOW", "HELD_RECOVERY", "yellow_reading", monitorTrigger);
    }
    if (trendBlocks(cutoffs.p30_yellow)) {
      return result("YELLOW", "HELD_RECOVERY", "uncertainty", monitorTrigger);
    }
    if (!confirms(clinicalVisit, previous, "YELLOW")
      || (postSam && previous.measured_on < yellowSince)) {
      return result("YELLOW", "HELD_RECOVERY", "yellow_confirmation", monitorTrigger);
    }
    return result("GREEN", "RECOVERED", "recovered");
  }

  // Saved assessments carry history across evaluations. Replay newer visits, or the entire
  // recent window when there are no saved assessments. A saved decision from today must
  // not let the same visit count as both the red step-down and the final release.
  let lastSaved = null;
  for (const row of history) {
    if (row.day === asof && (row.tier === "GREEN"
      || (row.tier === "YELLOW" && (prior === "RED" || row.tier_transition === "STEP_DOWN")))) continue;
    const wasRecentlyRed = recent(row.day, lastRed, rules.post_sam_window_days);
    const tier = row.tier === "GREEN" && wasRecentlyRed ? "YELLOW" : row.tier;
    remember(tier, row.day, row.trigger);
    lastSaved = row.day;
  }
  let previous = null;
  for (const visit of cleanVisits) {
    if ((!lastSaved || visit.date > lastSaved) && recent(asof, visit.date, rules.post_sam_window_days)) {
      const assessment = review(visit, previous);
      remember(assessment.tier, visit.date, assessment.trigger);
    }
    if (visit.l2_flags.includes("DANGER_SIGN")) dangerDays.push(visit.date);
    previous = visit;
  }
  return review(current, previous);
}
