import { ageDaysFromDob, ageMonthsFromDob } from "./riskEngine.js";

const REASON_ORDER = { RED_OPEN: 0, REMEASURE: 1, DUE: 2 };

export function buildLocalDueList({
  children = [],
  measurements = [],
  actions = [],
  attendance = [],
  asof = "2026-10-15",
  sessionDate = null,
  weighedChildIds = new Set(),
}) {
  const absentToday = new Set(
    (attendance || [])
      .filter((a) => !a.deleted_at && a.present === false && (!sessionDate || a.date === sessionDate))
      .map((a) => a.child_id),
  );

  const latestMeasByChild = new Map();
  for (const m of measurements || []) {
    if (m.deleted_at) continue;
    const prev = latestMeasByChild.get(m.child_id);
    const mKey = String(m.date || m.measured_at || "");
    const pKey = prev ? String(prev.date || prev.measured_at || "") : "";
    if (!prev || mKey > pKey) {
      latestMeasByChild.set(m.child_id, m);
    }
  }

  const openActionByChild = new Map();
  for (const a of actions || []) {
    if (a.deleted_at || (a.status !== "OPEN" && a.status !== "ESCALATED")) continue;
    const prev = openActionByChild.get(a.child_id);
    if (!prev || (a.tier === "RED" && prev.tier !== "RED")) {
      openActionByChild.set(a.child_id, a);
    }
  }

  const due = [];
  for (const ch of children || []) {
    if (ch.deleted_at || ch.is_practice) continue;
    if (weighedChildIds.has(ch.child_id) || absentToday.has(ch.child_id)) continue;

    const ageDays = ageDaysFromDob(ch.dob, asof);
    const ageMonths = ageMonthsFromDob(ch.dob, asof);
    const lastMeas = latestMeasByChild.get(ch.child_id) || null;
    const daysSince = lastMeas?.date
      ? Math.max(0, Math.round((new Date(`${asof}T00:00:00Z`) - new Date(`${String(lastMeas.date).slice(0, 10)}T00:00:00Z`)) / 86400000))
      : 999;

    const openAct = openActionByChild.get(ch.child_id) || null;
    let reason = null;
    if (openAct) {
      reason = openAct.tier === "RED" ? "RED_OPEN" : "REMEASURE";
    } else {
      const cadenceDays = ageMonths < 24 ? 28 : 56;
      if (daysSince >= cadenceDays) {
        reason = "DUE";
      }
    }
    if (!reason) continue;

    due.push({
      child: ch,
      ageDays,
      ageMonths,
      reason,
      tier: openAct?.tier || lastMeas?.tier || "GREEN",
      lastMeas,
    });
  }

  due.sort((a, b) => {
    const rDiff = (REASON_ORDER[a.reason] ?? 9) - (REASON_ORDER[b.reason] ?? 9);
    if (rDiff !== 0) return rDiff;
    const hhCmp = String(a.child.household_id || "").localeCompare(String(b.child.household_id || ""));
    if (hhCmp !== 0) return hhCmp;
    return String(a.child.child_id || "").localeCompare(String(b.child.child_id || ""));
  });

  return due;
}
