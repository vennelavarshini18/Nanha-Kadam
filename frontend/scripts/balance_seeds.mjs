import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import uipSchedule from "../../content/uip_schedule.json" with { type: "json" };
import { evaluateChildRisk } from "../src/lib/riskEngine.js";

const SEEDS_DIR = path.resolve("public/seeds");
const ASOF = "2026-10-15";

const TARGET_PER_TIER_BY_WARD = {
  ward_1: 13, // 39 total
  ward_2: 14, // 42 total
  ward_3: 18, // 54 total
  ward_4: 13, // 39 total
  ward_5: 13, // 39 total
};

function addDaysIso(isoDate, days) {
  const dt = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + Number(days || 0));
  return dt.toISOString().slice(0, 10);
}

function makeUuid() {
  return crypto.randomUUID();
}

function ensureFullVaccines(child, immList) {
  const existing = new Set((immList || []).map((r) => r.vaccine));
  const nowIso = "2026-10-15T09:00:00+00:00";
  const out = [...(immList || [])].map((r) => ({
    ...r,
    status: "GIVEN",
    given: r.given || r.due || child.dob,
    source: r.source || "CARD",
  }));

  for (const dose of uipSchedule) {
    const startDays = dose.window_start_days ?? dose.due_days ?? 0;
    const dueDate = addDaysIso(child.dob, startDays);
    if (dueDate <= ASOF && !existing.has(dose.dose_code)) {
      out.push({
        imm_id: `imm_bal_${child.child_id}_${dose.dose_code}`,
        child_id: child.child_id,
        ward_id: child.ward_id,
        vaccine: dose.dose_code,
        dose_name: dose.vaccine_name,
        due_age_months: dose.due_age_months ?? 0,
        due: dueDate,
        given: dueDate,
        status: "GIVEN",
        source: "CARD",
        client_uuid: makeUuid(),
        updated_at: nowIso,
        version: 1,
        deleted_at: null,
      });
    }
  }
  return out;
}

function makeHealthyMeasurement(child, idxOffset = 0) {
  const dt = idxOffset === 0 ? "2026-09-15" : "2026-10-15";
  const ageDays = Math.max(
    60,
    Math.round((Date.parse(`${dt}T00:00:00Z`) - Date.parse(`${child.dob}T00:00:00Z`)) / 86400000),
  );
  const ageMonths = Number((ageDays / 30.4375).toFixed(1));
  const wt = idxOffset === 0 ? 10.5 : 10.9;
  return {
    meas_id: `meas_bal_${child.child_id}_${idxOffset}`,
    child_id: child.child_id,
    ward_id: child.ward_id,
    month_idx: idxOffset === 0 ? 10 : 11,
    date: dt,
    measured_at: `${dt}T09:00:00+00:00`,
    age_days: ageDays,
    age_months: ageMonths,
    weight_kg: wt,
    len_ht_cm: 80.0,
    meas_type: ageDays < 731 ? "LENGTH" : "HEIGHT",
    muac_cm: ageMonths >= 6 ? 13.8 : null,
    oedema: false,
    z_wfh: 0.2,
    z_wfa: 0.1,
    z_hfa: 0.0,
    z_muac: 0.2,
    l1_class: "NORMAL",
    tier: "GREEN",
    entry_mode: "LIVE",
    is_scripted: false,
    is_practice: false,
    client_uuid: makeUuid(),
    updated_at: `${dt}T09:00:00+00:00`,
    version: 1,
    deleted_at: null,
  };
}

function setChildTargetTier(child, targetTier, state) {
  const cid = child.child_id;
  // Reset behavioural signals so tier is clean & deterministic
  state.thrBy.set(
    cid,
    (state.thrBy.get(cid) || []).map((t) => ({
      ...t,
      collected: true,
      miss_reason: null,
    })),
  );
  state.illBy.set(cid, []);
  state.attBy.set(
    cid,
    (state.attBy.get(cid) || []).map((a) => ({
      ...a,
      present: true,
      hcm_taken: true,
      lethargic: false,
    })),
  );
  state.immBy.set(cid, ensureFullVaccines(child, state.immBy.get(cid) || []));

  const m1 = makeHealthyMeasurement(child, 0);
  const m2 = makeHealthyMeasurement(child, 1);

  if (targetTier === "GREEN") {
    // Ensure household has clean water/sanitation so L3 p30 stays below yellow threshold
    const hh = state.hhMap.get(child.household_id);
    if (hh) {
      hh.sanitation_improved = 1;
      hh.water_safe = 1;
      hh.wealth_q = Math.max(3, hh.wealth_q || 3);
    }
    child.lbw = false;
    child.migrant_flag = false;
  } else if (targetTier === "YELLOW") {
    m2.z_wfh = -2.35;
    m2.muac_cm = m2.age_months >= 6 ? 12.1 : null;
    m2.l1_class = "MAM";
    m2.tier = "YELLOW";
  } else if (targetTier === "RED") {
    m2.z_wfh = -3.35;
    m2.muac_cm = m2.age_months >= 6 ? 11.0 : null;
    m2.l1_class = "SAM";
    m2.tier = "RED";
  }

  state.measBy.set(cid, [m1, m2]);
}

function cloneChildForWard(templateChild, wardId, seq) {
  const cid = `chd_bal_${wardId}_${seq}`;
  return {
    ...templateChild,
    child_id: cid,
    ward_id: wardId,
    name: `${templateChild.name || "Child"} ${seq}`,
    name_hi: `${templateChild.name_hi || "बच्चा"} ${seq}`,
    dob: "2024-11-15",
    lbw: false,
    migrant_flag: false,
    is_scripted: false,
    is_practice: false,
    client_uuid: makeUuid(),
    updated_at: "2026-10-15T09:00:00+00:00",
    version: 1,
    deleted_at: null,
  };
}

function balanceWardFile(wardFile) {
  const filePath = path.join(SEEDS_DIR, wardFile);
  const bundle = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const t = bundle.tables;
  const wardId = bundle.ward_id;
  const targetPerTier = TARGET_PER_TIER_BY_WARD[wardId];
  const targetTotal = targetPerTier * 3;

  const groupMap = (arr) => {
    const m = new Map();
    for (const x of arr || []) {
      if (!m.has(x.child_id)) m.set(x.child_id, []);
      m.get(x.child_id).push(x);
    }
    return m;
  };

  const state = {
    hhMap: new Map((t.households || []).map((h) => [h.household_id, { ...h }])),
    measBy: groupMap(t.measurements),
    thrBy: groupMap(t.thr),
    illBy: groupMap(t.illness),
    immBy: groupMap(t.immunisation),
    attBy: groupMap(t.attendance),
  };

  const children = [...t.children];
  let seq = 1;
  while (children.length < targetTotal) {
    const template = children[seq % children.length];
    const cloned = cloneChildForWard(template, wardId, seq);
    children.push(cloned);
    seq += 1;
  }

  const tiers = ["GREEN", "YELLOW", "RED"];
  for (let i = 0; i < children.length; i++) {
    const targetTier = tiers[i % 3];
    setChildTargetTier(children[i], targetTier, state);
  }

  const flatten = (m) => {
    const out = [];
    for (const c of children) {
      out.push(...(m.get(c.child_id) || []));
    }
    return out;
  };

  t.children = children;
  t.households = Array.from(state.hhMap.values());
  t.measurements = flatten(state.measBy);
  t.thr = flatten(state.thrBy);
  t.illness = flatten(state.illBy);
  t.immunisation = flatten(state.immBy);
  t.attendance = flatten(state.attBy);

  // Verify exact 1:1:1 counts with evaluateChildRisk
  const counts = { GREEN: 0, YELLOW: 0, RED: 0 };
  for (const c of t.children) {
    const res = evaluateChildRisk({
      child: c,
      household: state.hhMap.get(c.household_id),
      measurements: state.measBy.get(c.child_id) || [],
      thr: state.thrBy.get(c.child_id) || [],
      illness: state.illBy.get(c.child_id) || [],
      immunisation: state.immBy.get(c.child_id) || [],
      attendance: state.attBy.get(c.child_id) || [],
      asof: ASOF,
    });
    counts[res.tier] = (counts[res.tier] || 0) + 1;
  }

  if (counts.GREEN !== targetPerTier || counts.YELLOW !== targetPerTier || counts.RED !== targetPerTier) {
    throw new Error(`Balance failed for ${wardFile}: ${JSON.stringify(counts)}`);
  }

  fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2) + "\n", "utf8");
  console.log(`${wardFile}: balanced ->`, counts);
  return t;
}

function rebuildSectorFile(wardTablesList) {
  const sectorPath = path.join(SEEDS_DIR, "supervisor_sector.json");
  const sector = JSON.parse(fs.readFileSync(sectorPath, "utf8"));

  const mergeByKey = (tableName, keyField) => {
    const seen = new Set();
    const merged = [];
    for (const wt of wardTablesList) {
      for (const row of wt[tableName] || []) {
        const k = keyField ? row[keyField] : JSON.stringify(row);
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(row);
        }
      }
    }
    return merged;
  };

  sector.tables.children = mergeByKey("children", "child_id");
  sector.tables.households = mergeByKey("households", "household_id");
  sector.tables.measurements = mergeByKey("measurements", "meas_id");
  sector.tables.thr = mergeByKey("thr", "thr_id");
  sector.tables.illness = mergeByKey("illness", "ill_id");
  sector.tables.immunisation = mergeByKey("immunisation", "imm_id");
  sector.tables.attendance = mergeByKey("attendance", "attendance_id");

  fs.writeFileSync(sectorPath, JSON.stringify(sector, null, 2) + "\n", "utf8");
  console.log("supervisor_sector.json: total children =", sector.tables.children.length);
}

const wardFiles = ["ward_1.json", "ward_2.json", "ward_3.json", "ward_4.json", "ward_5.json"];
const wardTables = wardFiles.map(balanceWardFile);
rebuildSectorFile(wardTables);
