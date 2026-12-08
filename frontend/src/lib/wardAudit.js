import { evaluateChildRisk } from "./riskEngine.js";
import { isNrcReferral } from "./referrals.js";
import { indiaDate } from "./calendarDate.js";
import recoveryRules from "../../../config/recovery_thresholds.json" with { type: "json" };

const DAY_MS = 86400000;
const POST_SAM_DAYS = recoveryRules.post_sam_window_days;
export function auditDay(value) {
  if (!value) return "";
  const text = String(value);
  if (!text.includes("T")) return text.slice(0, 10);
  // Serialized legacy server timestamps without an offset are UTC.
  const instant = new Date(/[zZ]$|[+-]\d{2}:\d{2}$/.test(text) ? text : text + "Z");
  return Number.isNaN(instant.valueOf()) ? "" : indiaDate(instant);
}
export function shiftAuditDay(day, offset) {
  return new Date(Date.parse(day) + offset * DAY_MS).toISOString().slice(0, 10);
}
const inWindow = (day, start, end) => Boolean(day && day >= start && day <= end);
const monthAge = (child, day) => (Date.parse(day) - Date.parse(child.dob)) / DAY_MS / 30.4375;
const homeAge = (child, day) => {
  const age = monthAge(child, day);
  return age >= 0 && age < 36;
};
const activeAt = (child, day, ageGroup) => {
  if (child.is_practice || child.deleted_at || (child.enrolled_at && auditDay(child.enrolled_at) > day)) return false;
  if (child.status === "MIGRATED_OUT" && (!child.migrated_on || auditDay(child.migrated_on) <= day)) return false;
  const age = monthAge(child, day);
  return age >= 0 && age < 72 && (ageGroup === "ALL" || (ageGroup === "HOME" ? age < 36 : age >= 36));
};
const valid = (rows = []) => rows.filter((row) => !row.deleted_at && !row.is_practice);
const isStockout = (row) => row.stockout_flag || Number(row.stockout_days) > 0;
const missedRation = (row) => row.collected === false || (row.collected == null && row.distributed === false);
const supplyGap = (row) => /STOCKOUT|STOCK_OUT|STOCK_OUTAGE|NO_STOCK/i.test(row.miss_reason || "");
const gpsOut = (row) => row.gps_status === "OUT_OF_RANGE" || row.gps_status === "NEAR"
  || row.dist_bucket === ">450m" || row.dist_bucket === "<=450m" || Number(row.dist_m) > 150;
const completeAction = (row) =>
  !row.override_not_applicable && ["DONE", "RE_MEASURED", "REFERRED", "CLOSED", "COMPLETED"].includes(row.status);
const sub = (key, count) => ({ key, count });
const metric = (items, n, denominator, subs = []) => ({ items, n, denominator, subs });
const metricKeys = ["urgent", "watch", "recovery", "postSam", "health", "coverage", "gps", "quality", "field", "closure", "stockout", "burden"];

// Confirm sustained recovery from two accepted normal readings after the hold.
function postSamCheck(referrals = [], readings, end, start, facilities) {
  for (const referral of valid(referrals)) {
    if (referral.status !== "DISCHARGED" || !referral.discharged_on || !isNrcReferral(referral, facilities)) continue;
    const eligible = shiftAuditDay(auditDay(referral.discharged_on), POST_SAM_DAYS);
    const dates = readings.filter((row) => row.l1_class === "NORMAL" && row.oedema === false
      && auditDay(row.date) >= eligible && auditDay(row.date) <= end).map((row) => auditDay(row.date)).reverse();
    const confirmation = dates.length && dates.find((day) => day >= shiftAuditDay(dates[0], recoveryRules.yellow_confirm_days));
    if (confirmation && inWindow(confirmation, start, end)) {
      return { discharge: auditDay(referral.discharged_on), date: confirmation };
    }
  }
  return null;
}

function auditRisk(detail, end, current) {
  if (current && detail.risk) return detail.risk;
  return evaluateChildRisk({ ...detail, asof: end, includeForecast: false });
}

function evaluateWard(children, context, wardId, end, current) {
  const start = shiftAuditDay(end, -29);
  const illnessStart = shiftAuditDay(end, -13);
  const cohort = new Set(children.map(({ child }) => child.child_id));
  const households = new Set(children.map(({ child }) => child.household_id));
  const cells = Object.fromEntries(metricKeys.map((key) => [key, []]));
  let nrc = 0, missed = 0, urgentOther = 0, vaccines = 0, illnesses = 0, verified = 0, out = 0, pins = 0;
  let scale = 0, overdue = 0, onTime = 0, weighed = 0, checkedReadings = 0, passedChecks = 0;
  const stock = valid(context.thrStock).filter((row) => row.ward_id === wardId && isStockout(row)
    && inWindow(auditDay(row.month ? row.month + "-01" : row.date), start, end));
  const reports = valid(context.supplyReports).filter((row) => row.ward_id === wardId && row.kind === "STOCKOUT"
    && (inWindow(auditDay(row.reported_at), start, end) || (current && !context.readOnly
      && row.status === "ESCALATED" && row.month === end.slice(0, 7))));
  const stockMonths = new Set(stock.map((row) => row.month || auditDay(row.date).slice(0, 7)));
  const childMeasurements = new Map();

  for (const detail of children) {
    const { child } = detail;
    const risk = auditRisk(detail, end, current && context.hasCurrentRisk);
    const readings = valid(detail.measurements).filter((row) => auditDay(row.date) <= end)
      .sort((a, b) => auditDay(b.date).localeCompare(auditDay(a.date)));
    childMeasurements.set(child.child_id, readings);
    const accepted = readings.filter((row) => !row.dq_flagged && !context.rejectedIds.has(row.meas_id));
    const latest = accepted[0];
    const lastDate = auditDay(latest?.date);
    const childEntry = { id: child.child_id, child, risk, lastDate, age: Math.floor(monthAge(child, end)), type: "child" };
    const referrals = valid(detail.referrals).filter((row) => isNrcReferral(row, context.facilities)
      && auditDay(row.created) <= end && !["COMPLETED", "CANCELLED"].includes(row.status)
      && (!row.discharged_on || auditDay(row.discharged_on) > end)
      && (!["DISCHARGED", "CLOSED"].includes(row.status) || row.discharged_on));
    const sam = (risk.l1Class || latest?.l1_class) === "SAM";
    const isUrgent = sam || risk.tier === "RED";
    const drift = risk.trigger === "EARLY_DRIFT" || risk.l2Flags?.includes("SILENT_DROPOFF")
      || (childEntry.age < 24 && risk.l2Flags?.includes("FLATLINE"));
    const watch = !isUrgent && (risk.l1Class === "MAM" || (risk.tier === "YELLOW" && drift));
    const hold = risk.tier === "YELLOW" && ["HELD_RECOVERY", "STEP_DOWN"].includes(risk.tierTransition)
      && (risk.tierTransition === "STEP_DOWN" || ["POST_SAM_MONITORING", "POST_SAM_STEPDOWN"].includes(risk.trigger)
        || /post_sam/.test(risk.recoveryGateReason?.code || ""));
    if (isUrgent || referrals.length) {
      cells.urgent.push({ ...childEntry, referrals, sam });
      nrc += referrals.length;
      if (isUrgent && !sam) urgentOther++;
    }
    if (isUrgent || watch) cells.burden.push(childEntry);
    const ration = valid(detail.thr).filter((row) =>
      inWindow(auditDay(row.distribution_date || row.collected_on || (row.period && row.period + "-01")), start, end)
      && row.entitled !== false && missedRation(row) && (!row.collected_on || auditDay(row.collected_on) > end));
    const gaps = ration.filter((row) => supplyGap(row) || stockMonths.has((row.period || auditDay(row.distribution_date)).slice(0, 7)));
    for (const row of gaps) cells.stockout.push({ ...childEntry, id: row.thr_id, type: "ration", date: row.distribution_date || row.period, stockout: true });
    if (watch) {
      const familyMisses = ration.filter((row) => !gaps.includes(row) && (risk.l2Flags?.includes("SILENT_DROPOFF")
        || /^(FAMILY|ABSENT|REFUSED|MIGRANT|MISSED|NOT_COLLECTED)/i.test(row.miss_reason || "")));
      missed += familyMisses.length;
      cells.watch.push({ ...childEntry, stockout: gaps.length > 0, familyMisses: familyMisses.length });
    }
    if (hold) cells.recovery.push({ ...childEntry, recoveryHold: true });
    if (risk.tier === "GREEN") {
      const check = postSamCheck(detail.referrals, accepted, end, start, context.facilities);
      const since = shiftAuditDay(start, -POST_SAM_DAYS);
      const hadSam = accepted.some((r) => r.l1_class === "SAM" && inWindow(auditDay(r.date), since, end))
        || detail.riskHistory?.some((r) => r.l1_class === "SAM" && inWindow(auditDay(r.asof), since, end));
      if (check || (hadSam && risk.tierTransition === "RECOVERED" && inWindow(lastDate, start, end))) {
        cells.postSam.push({ ...childEntry, ...check, type: "postSam" });
      }
    }

    const doses = new Map();
    for (const row of valid(detail.immunisation)) {
      if (row.due && auditDay(row.due) < end && (!row.given || auditDay(row.given) > end)
        && (row.status !== "GIVEN" || row.given)) doses.set(row.vaccine || row.dose_name || row.imm_id, row);
    }
    const episodes = valid(detail.illness).filter((row) =>
      inWindow(auditDay(row.start), illnessStart, end) && /FEVER|DIARRH/i.test(row.type || ""));
    if (doses.size || episodes.length) {
      vaccines += doses.size;
      illnesses += episodes.length;
      cells.health.push({ ...childEntry, vaccines: [...doses.values()], illnesses: episodes });
    }

    const weighing = readings.find((row) => auditDay(row.date) >= start && !row.dq_flagged
      && !context.rejectedIds.has(row.meas_id) && Number(row.weight_kg) > 0);
    if (weighing) weighed++;
    cells.coverage.push({ ...childEntry, type: "weighing", date: weighing?.date, covered: Boolean(weighing), weight: weighing?.weight_kg });

    for (const row of valid(detail.visits)) {
      const day = auditDay(row.actual || row.visit_date);
      if (!inWindow(day, start, end) || !homeAge(child, day) || (row.type && !/HOME/i.test(row.type))) continue;
      const isVerified = row.gps_status === "VERIFIED" && !gpsOut(row);
      const outOfRange = gpsOut(row);
      if (isVerified) verified++;
      if (outOfRange) out++;
      cells.gps.push({ ...childEntry, id: row.visit_id, type: "visit", date: day, isVerified, outOfRange,
        distance: row.dist_m ?? context.visitDistances[row.visit_id], bucket: row.dist_bucket });
    }

    const quality = new Map();
    for (const row of readings) {
      if (!inWindow(auditDay(row.date), start, end)) continue;
      if (row.dq_flagged || context.rejectedIds.has(row.meas_id)) quality.set(row.meas_id, { row, code: "FLAGGED" });
    }
    for (const event of context.dqByChild.get(child.child_id) || []) {
      const row = readings.find((m) => m.meas_id === event.meas_id);
      if (row && inWindow(auditDay(event.detected_at || row.date), start, end)) quality.set(row.meas_id, { row, code: event.type });
    }
    for (const row of readings) {
      if (!inWindow(auditDay(row.date), start, end)) continue;
      if (quality.has(row.meas_id)) checkedReadings++;
      else if (context.acceptedIds.has(row.meas_id)) {
        checkedReadings++;
        passedChecks++;
      }
    }
    for (const { row, code } of quality.values()) {
      const previous = readings.find((m) => auditDay(m.date) < auditDay(row.date) && !m.dq_flagged
        && !context.rejectedIds.has(m.meas_id));
      cells.quality.push({ ...childEntry, id: row.meas_id, type: "reading", date: row.date,
        weight: row.weight_kg, height: row.len_ht_cm, previous, code });
    }

    const due = [];
    for (const row of valid(detail.actions)) {
      const actionDay = auditDay(row.created);
      if (row.override_not_applicable || (actionDay && actionDay > end) || !inWindow(auditDay(row.due), start, end)) continue;
      due.push({ id: row.action_id, due: auditDay(row.due), closedAt: completeAction(row) ? auditDay(row.resolved_at) : "",
        taskCode: row.action_code, stockout: gaps.length > 0 });
    }
    for (const item of context.followups.get(child.child_id) || []) {
      const task = item.ASSIGNED || item.REPORTED;
      if (auditDay(task.updated_at) > end || !inWindow(auditDay(task.due), start, end)) continue;
      due.push({ id: task.followup_id, due: auditDay(task.due), closedAt: auditDay(item.CONFIRMED?.updated_at),
        task: task.task, followupId: task.followup_id, assigned: Boolean(item.ASSIGNED),
        reminded: Boolean(item.REMINDED), stockout: gaps.length > 0 });
    }
    for (const row of due) {
      const closed = Boolean(row.closedAt && row.closedAt <= end);
      const onSchedule = closed && row.closedAt <= row.due;
      if (onSchedule) onTime++;
      if (!closed && row.due < end) overdue++;
      cells.closure.push({ ...childEntry, ...row, type: "followup", closed, onSchedule });
    }
  }

  const auditVisits = cells.gps.length;
  for (const row of valid(context.locationUpdates)) {
    if (row.ward_id !== wardId || !households.has(row.household_id)
      || !inWindow(auditDay(row.received_at || row.updated_at), start, end)) continue;
    pins++;
    cells.gps.push({ id: row.event_id, householdId: row.household_id, type: "pin",
      date: auditDay(row.received_at || row.updated_at), code: row.reason });
  }
  for (const row of context.weightChecks) {
    if (row.check.ward_id !== wardId || !inWindow(auditDay(row.session.session_date), start, end)
      || !row.check.samples?.some((sample) => cohort.has(sample.child_id))) continue;
    scale++;
    cells.quality.push({ id: row.check.session_id, type: "scale", date: row.session.session_date,
      count: row.check.shifted_count, total: row.check.eligible_count });
  }
  for (const event of context.dqEvents) {
    if (event.ward_id !== wardId || event.meas_id || !inWindow(auditDay(event.detected_at), start, end)) continue;
    cells.quality.push({ id: event.dq_id, type: "quality", date: auditDay(event.detected_at), code: event.type });
  }
  for (const row of stock) {
    cells.stockout.push({ id: row.stock_id, type: "stock", date: row.date || row.month, count: row.stockout_days });
  }
  for (const row of reports) {
    cells.stockout.push({ id: row.report_id, type: "supply", date: auditDay(row.reported_at), escalated: row.status === "ESCALATED" });
  }
  const watchChildren = new Map(cells.watch.map((entry) => [entry.id, entry]));
  for (const entry of cells.recovery) watchChildren.set(entry.id, { ...watchChildren.get(entry.id), ...entry });
  const watchEntries = [...watchChildren.values(), ...cells.stockout.filter((row) => row.type === "stock" || row.type === "supply")];
  const stockCount = stock.length + reports.filter((row) => !stockMonths.has(row.month)).length;
  const total = children.length;
  const observations = readingsCount(childMeasurements, start);

  return {
    urgent: metric(cells.urgent, cells.urgent.filter((entry) => entry.sam).length, total,
      [sub("nrc", nrc), sub("urgentOther", urgentOther)]),
    watch: metric(watchEntries, cells.watch.length, total, [sub("stockout", stockCount), sub("rationMiss", missed), sub("monitor", cells.recovery.length)]),
    recovery: metric(cells.recovery, cells.recovery.length, total, [sub("monitor", cells.recovery.length)]),
    postSam: metric(cells.postSam, cells.postSam.length, total),
    health: metric(cells.health, cells.health.length, total, [sub("vaccines", vaccines), sub("illness", illnesses)]),
    coverage: metric(cells.coverage, weighed, total, [sub("missing", total - weighed)]),
    gps: metric(cells.gps, verified, auditVisits, [sub("out", out), sub("pins", pins)]),
    quality: metric(cells.quality, cells.quality.length, observations, [sub("scale", scale)]),
    field: metric([...cells.gps, ...cells.quality, ...cells.closure], verified + passedChecks, auditVisits + checkedReadings,
      [sub("out", out), sub("dq", cells.quality.length), sub("overdue", overdue), sub("pins", pins), sub("scale", scale)]),
    closure: metric(cells.closure, onTime, cells.closure.length, [sub("overdue", overdue)]),
    stockout: metric(cells.stockout, stockCount, null, [sub("rationMiss", cells.stockout.filter((item) => item.type === "ration").length)]),
    burden: metric(cells.burden, cells.burden.length, total, [sub("nrc", nrc)]),
  };
}

function readingsCount(byChild, start) {
  return [...byChild.values()].reduce((total, rows) => total + rows.filter((row) => auditDay(row.date) >= start).length, 0);
}

function aggregate(rows, key) {
  const subs = new Map();
  for (const row of rows) for (const { key: name, count } of row[key].subs) subs.set(name, (subs.get(name) || 0) + count);
  return metric(rows.flatMap((row) => row[key].items), rows.reduce((sum, row) => sum + row[key].n, 0),
    key === "stockout" ? null : rows.reduce((sum, row) => sum + row[key].denominator, 0),
    [...subs].map(([name, count]) => sub(name, count)));
}

export const auditRate = ({ n, denominator }) => denominator ? n / denominator : null;
export function auditTrend(cell, prior) {
  if (cell.denominator === 0 || prior.denominator === 0) return null;
  const delta = cell.denominator == null ? cell.n - prior.n : auditRate(cell) - auditRate(prior);
  return Math.abs(delta) < 0.005 ? "flat" : delta > 0 ? "up" : "down";
}

export function auditTone(key, cell) {
  const rate = auditRate(cell);
  if (key === "stockout") return ["optimal", "low", "elevated", "priority"][Math.min(3, cell.n)];
  if (rate == null) return "empty";
  if (["coverage", "gps", "closure", "field"].includes(key)) {
    return rate >= 0.95 ? "optimal" : rate >= 0.85 ? "low" : rate >= 0.70 ? "elevated" : "priority";
  }
  return rate === 0 ? "optimal" : rate < 0.05 ? "low" : rate < 0.15 ? "elevated" : "priority";
}

export function buildWardAudit({
  wards = [], users = [], details = {}, ageGroup = "ALL", asof, readOnly = false, hasCurrentRisk = true,
  facilities = [], thrStock = [], locationUpdates = [], weightChecks = [], followupEvents = [],
  acceptedMeasurements = [], rejectedMeasurements = [], dqEvents = [], visitDistances = {}, supplyReports = [], lastSync = {},
}) {
  const priorEnd = shiftAuditDay(asof, -30);
  const byWard = new Map(wards.map((ward) => [ward.ward_id, []]));
  const dqByChild = new Map();
  const owners = new Map();
  for (const detail of Object.values(details)) {
    byWard.get(detail.child.ward_id)?.push(detail);
    for (const reading of detail.measurements || []) owners.set(reading.meas_id, detail.child.child_id);
  }
  for (const event of dqEvents) {
    const childId = event.child_id || owners.get(event.meas_id);
    if (!childId) continue;
    if (!dqByChild.has(childId)) dqByChild.set(childId, []);
    dqByChild.get(childId).push(event);
  }
  const groups = new Map();
  for (const event of valid(followupEvents).filter((row) => auditDay(row.updated_at) <= asof)) {
    if (!groups.has(event.followup_id)) groups.set(event.followup_id, {});
    groups.get(event.followup_id)[event.stage] = event;
  }
  const followups = new Map();
  for (const item of groups.values()) {
    const childId = (item.ASSIGNED || item.REPORTED)?.child_id;
    if (!childId) continue;
    if (!followups.has(childId)) followups.set(childId, []);
    followups.get(childId).push(item);
  }
  const context = { facilities, thrStock, locationUpdates, weightChecks, dqByChild, dqEvents, visitDistances,
    supplyReports, followups, readOnly, hasCurrentRisk,
    acceptedIds: new Set(acceptedMeasurements.map((row) => row.meas_id)),
    rejectedIds: new Set(rejectedMeasurements.map((row) => row.meas_id)),
  };
  const rows = [...wards].sort((a, b) => a.ward_no - b.ward_no).map((ward) => {
    const children = byWard.get(ward.ward_id);
    const selected = children.filter(({ child }) => activeAt(child, asof, ageGroup));
    const previous = children.filter(({ child }) => activeAt(child, priorEnd, ageGroup));
    const worker = users.find((user) => user.user_id === ward.aww_user_id)
      || users.find((user) => user.role === "AWW" && user.ward_id === ward.ward_id);
    return {
      ward, worker, lastSync: readOnly ? null : lastSync[ward.ward_id],
      cells: evaluateWard(selected, context, ward.ward_id, asof, true),
      prior: evaluateWard(previous, context, ward.ward_id, priorEnd, false),
    };
  });
  const village = {
    cells: Object.fromEntries(metricKeys.map((key) => [key, aggregate(rows.map((r) => r.cells), key)])),
    prior: Object.fromEntries(metricKeys.map((key) => [key, aggregate(rows.map((r) => r.prior), key)])),
  };
  const modelWard = [...rows].filter((row) => row.cells.coverage.n > 0 && row.cells.postSam.n > 0)
    .sort((a, b) => auditRate(b.cells.coverage) - auditRate(a.cells.coverage)
      || b.cells.postSam.n - a.cells.postSam.n)[0];
  return { rows, village, modelWard };
}
