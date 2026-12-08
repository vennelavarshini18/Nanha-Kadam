import { isFeatureEnabled } from "./features.js";
import uipSchedule from "../../../content/uip_schedule.json" with { type: "json" };
import { db } from "../db/dexie.js";
import { apiUrl, getAuthToken } from "./syncClient.js";

export const DEFAULT_GRACE_DAYS = 14;

const DOSE_CODE_ALIASES = {
  DPT_B1: "DPT-BOOSTER-1",
  "DPT-B1": "DPT-BOOSTER-1",
  DPT_B2: "DPT-BOOSTER-2",
  "DPT-B2": "DPT-BOOSTER-2",
  OPV_B: "OPV-BOOSTER",
  "OPV-B": "OPV-BOOSTER",
  PCV_B: "PCV-BOOSTER",
  "PCV-B": "PCV-BOOSTER",
};

export function normalizeDoseCode(code) {
  const upper = String(code || "").trim().toUpperCase();
  if (!upper) return "";
  return DOSE_CODE_ALIASES[upper] || upper.replace(/_/g, "-");
}

export function isVaccinesEnabled() {
  return isFeatureEnabled("vaccines", true);
}

function addDaysIso(isoDate, days) {
  if (!isoDate) return null;
  const dt = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return null;
  dt.setUTCDate(dt.getUTCDate() + Number(days || 0));
  return dt.toISOString().slice(0, 10);
}

/**
 * Pure, deterministic classification of a single UIP vaccine dose.
 * Mirrors backend/app/services/vaccines.py::vaccine_status.
 */
export function vaccineStatus({
  dob,
  dose,
  givenOn = null,
  source = null,
  asof = null,
  graceDays = DEFAULT_GRACE_DAYS,
}) {
  if (givenOn && (!asof || String(givenOn).slice(0, 10) <= String(asof).slice(0, 10))) return "GIVEN";
  if (!givenOn && source === "UNKNOWN") return "UNKNOWN";
  if (!dob || !asof || !dose) return "UNKNOWN";

  const startDays = dose.window_start_days ?? dose.due_days;
  if (startDays == null) return "UNKNOWN";
  const endDays = dose.window_end_days ?? startDays;

  const dueDate = addDaysIso(dob, Number(startDays));
  const endDate = addDaysIso(dob, Number(endDays) + Number(graceDays));
  if (!dueDate || !endDate) return "UNKNOWN";

  const asofStr = String(asof).slice(0, 10);
  if (asofStr < dueDate) return "UPCOMING";
  if (asofStr <= endDate) return "DUE";
  return "OVERDUE";
}

export function evaluateChildSchedule({
  dob,
  records = [],
  asof = "2026-10-15",
  graceDays = DEFAULT_GRACE_DAYS,
}) {
  const byCode = new Map();
  const asofDate = String(asof).slice(0, 10);
  for (const r of records) {
    if (r.deleted_at) continue;
    const givenAt = r.given || (r.status === "GIVEN" ? r.due : null);
    if (givenAt && String(givenAt).slice(0, 10) > asofDate) continue;
    const norm = normalizeDoseCode(r.vaccine);
    if (!norm) continue;
    const prev = byCode.get(norm);
    if (
      !prev ||
      (r.status === "GIVEN" && prev.status !== "GIVEN") ||
      (r.updated_at || "") > (prev.updated_at || "")
    ) {
      byCode.set(norm, r);
    }
  }

  const seen = new Set();
  const items = [];

  for (const dose of uipSchedule || []) {
    const code = dose.dose_code;
    const norm = normalizeDoseCode(code);
    seen.add(norm);
    const rec = byCode.get(norm) || null;
    let givenOn = rec?.given || null;
    let recSource = rec?.source || (rec?.status === "UNKNOWN" ? "UNKNOWN" : null);
    if (rec && rec.status === "GIVEN" && !givenOn) {
      givenOn = rec.due || null;
    }

    const status = vaccineStatus({
      dob,
      dose,
      givenOn,
      source: recSource,
      asof,
      graceDays,
    });

    items.push({
      dose_code: code,
      vaccine_name: dose.vaccine_name || code,
      name_hi: dose.name_hi || code,
      due_age_months: dose.due_age_months ?? null,
      due_label_hi: dose.due_label_hi || null,
      due_date: dob ? addDaysIso(dob, dose.due_days ?? 0) : rec?.due || null,
      given_date: rec?.given || null,
      status,
      source: rec?.source || null,
      imm_id: rec?.imm_id || null,
    });
  }

  for (const [code, rec] of byCode.entries()) {
    if (seen.has(code)) continue;
    items.push({
      dose_code: code,
      vaccine_name: rec.dose_name || code,
      name_hi: rec.dose_name || code,
      due_age_months: rec.due_age_months ?? null,
      due_label_hi: null,
      due_date: rec.due || null,
      given_date: rec.given || null,
      status: rec.status || "UNKNOWN",
      source: rec.source || null,
      imm_id: rec.imm_id || null,
    });
  }

  return items;
}

export async function recordChildVaccine({
  child,
  dose,
  givenDate,
  source = "CARD",
  session = null,
}) {
  const nowIso = new Date().toISOString();
  const clientUuid =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `00000000-0000-4000-8000-${Date.now().toString().slice(-12).padStart(12, "0")}`;

  const doseNorm = normalizeDoseCode(dose.dose_code);
  let existing = await db.immunisation.get([child.child_id, dose.dose_code]);
  if (!existing) {
    const childImm = await db.immunisation.where("child_id").equals(child.child_id).toArray();
    existing = childImm.find((r) => !r.deleted_at && normalizeDoseCode(r.vaccine) === doseNorm) || null;
  }
  const storedVaccine = existing?.vaccine || dose.dose_code;
  const record = {
    child_id: child.child_id,
    vaccine: storedVaccine,
    imm_id: existing?.imm_id || `imm_${Date.now().toString(36)}`,
    ward_id: child.ward_id,
    dose_name: dose.vaccine_name || dose.dose_code,
    due_age_months: dose.due_age_months ?? null,
    due: dose.due_date || givenDate,
    given: givenDate,
    status: "GIVEN",
    source,
    client_uuid: existing?.client_uuid || clientUuid,
    updated_at: nowIso,
    version: (existing?.version || 0) + 1,
    deleted_at: null,
  };

  await db.immunisation.put(record);
  await db.sync_queue.put({
    queue_id: `q_imm_${child.child_id}_${storedVaccine}_${Date.now()}`,
    table: "immunisation",
    record_id: record.imm_id,
    operation: "UPSERT",
    status: "PENDING",
    created_at: nowIso,
    client_uuid: record.client_uuid,
    updated_at: nowIso,
    version: record.version,
    deleted_at: null,
    payload: record,
  });

  if (typeof navigator !== "undefined" && navigator.onLine) {
    try {
      const token = await getAuthToken(session);
      const res = await fetch(apiUrl(`/api/v1/child/${child.child_id}/vaccines`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          vaccine: storedVaccine,
          given: givenDate,
          status: "GIVEN",
          source,
          client_uuid: record.client_uuid,
        }),
      });
      if (res.ok) {
        await db.sync_queue
          .where("record_id")
          .equals(record.imm_id)
          .modify({ status: "SYNCED" });
      }
    } catch {
      // Offline / server unreachable: local Dexie + outbox already persisted
    }
  }

  return record;
}
