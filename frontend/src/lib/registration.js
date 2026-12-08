import { familyCode } from "./thrIds.js";
import schedule from "../../../content/uip_schedule.json" with { type: "json" };
import { buildSyncMeta, createUuid36, db } from "../db/dexie.js";
import { indiaDate } from "./calendarDate.js";
import { hindiName } from "./registrationVoice.js";
import { GPS_DEFAULTS, haversineMeters, invalidateHouseholdPosition } from "./geoHelper.js";
import { ageDaysFromDob, computeWhoWfhZ, LENGTH_TO_HEIGHT_AGE_DAYS } from "./riskEngine.js";

export const ILLNESS_CHOICES = [
  ["DIARRHOEA", "दस्त", "Diarrhoea"],
  ["FEVER", "बुखार", "Fever"],
  ["COUGH", "खाँसी-जुकाम", "Cough"],
];

export const LOCATION_REASONS = [
  ["FAMILY_SHIFTED", "घर बदल लिया", "Family shifted"],
  ["INITIAL_PIN_INACCURATE", "पहली लोकेशन गलत थी", "Initial pin inaccurate"],
];

export function eligibleDoses(dob, day) {
  if (!dob || dob > day) return [];
  const age = ageDaysFromDob(dob, day);
  return schedule.filter((dose) => (dose.window_start_days ?? dose.due_days) <= age);
}

export function captureDoorstep(timeout = GPS_DEFAULTS.timeout_s * 1000) {
  return new Promise((resolve) => {
    const geo = globalThis.navigator?.geolocation;
    if (!geo) return resolve(null);
    let finished = false;
    const finish = (fix) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      resolve(fix);
    };
    const deadline = setTimeout(() => finish(null), timeout);
    try {
      geo.getCurrentPosition(({ coords }) => {
        const { latitude: lat, longitude: lon, accuracy } = coords;
        if (![lat, lon, accuracy].every(Number.isFinite) || accuracy < 0 || accuracy > GPS_DEFAULTS.max_accuracy_m) {
          finish(null);
          return;
        }
        finish({ lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)), accuracy_m: Math.round(accuracy) });
      }, () => finish(null), { enableHighAccuracy: true, timeout, maximumAge: 0 });
    } catch {
      finish(null);
    }
  });
}

function queueRecord(table, clientUuid, timestamp, payload, localRecords) {
  return {
    queue_id: `${table}:${clientUuid}`, table, ward_id: payload.ward_id,
    record_id: payload.child_id || payload.household_id || `chd_${clientUuid}`,
    operation: "UPSERT", status: "PENDING", created_at: timestamp, payload,
    local_records: localRecords,
    ...buildSyncMeta({ client_uuid: clientUuid, updated_at: timestamp }),
  };
}

function addDays(day, days) {
  const then = new Date(`${day}T00:00:00Z`);
  then.setUTCDate(then.getUTCDate() + days);
  return then.toISOString().slice(0, 10);
}

function measurementGeo(fix, household) {
  if (!fix || household?.lat == null || household?.lng == null) return "GPS_UNAVAILABLE";
  return haversineMeters(fix.lat, fix.lon, household.lat, household.lng) <= GPS_DEFAULTS.radius_m
    ? "VERIFIED" : "OUT_OF_RANGE";
}

export function buildRegistration({ draft, wardId, userId, existingHousehold, registrationId, now = new Date() }) {
  const time = now.toISOString();
  const day = draft.measuredDate;
  const suffix = registrationId;
  const meta = buildSyncMeta({ client_uuid: suffix, updated_at: time });
  const childId = `chd_${suffix}`;
  const fix = draft.fix;
  const textOrNull = (value) => value?.trim() || null;
  const decimal = (value) => value === "" || value == null ? null : Number(Number(value).toFixed(1));
  const identity = {
    name: textOrNull(draft.name), name_hi: textOrNull(hindiName(draft.name)), gender: draft.gender, dob: draft.dob,
    birth_weight_kg: decimal(draft.birthWeight), mother_name: textOrNull(draft.mother),
    father_or_guardian_name: textOrNull(draft.guardian), caregiver_phone: textOrNull(draft.phone),
    mcp_card_verified: draft.verified,
  };
  const household = existingHousehold || {
    household_id: `hh_${suffix}`, family_ration_code: familyCode(`hh_${suffix}`), ward_id: wardId, wealth_q: 3, migrant_flag: false,
    head_name: identity.mother_name || identity.father_or_guardian_name,
    water_src: draft.water || null, sanitation: draft.sanitation || null, created_at: time,
    lat: fix?.lat ?? null, lng: fix?.lon ?? null, geo_accuracy_m: fix?.accuracy_m ?? null,
    geo_updated_at: fix ? time : null, geo_updated_by: fix ? userId : null,
    geo_update_reason: fix ? "INITIAL_REGISTRATION" : null,
    ...meta,
  };
  const { gender, birth_weight_kg, ...details } = identity;
  const child = {
    ...details, child_id: childId, household_id: household.household_id, ward_id: wardId,
    sex: gender, birth_wt_kg: birth_weight_kg, lbw: birth_weight_kg != null && birth_weight_kg < 2.5,
    status: "ACTIVE", enrolled_at: time, is_practice: false, is_scripted: false, ...meta,
  };
  const ageDays = ageDaysFromDob(draft.dob, day);
  const measType = ageDays < LENGTH_TO_HEIGHT_AGE_DAYS ? "LENGTH" : "HEIGHT";
  const weight = decimal(draft.weight);
  const height = decimal(draft.height);
  const muac = ageDays / 30.4375 >= 6 ? decimal(draft.muac) : null;
  const measuredAt = day === indiaDate(now) ? time : new Date(`${day}T12:00:00+05:30`).toISOString();
  const z = computeWhoWfhZ({ sex: gender, weightKg: weight, lenHtCm: height, ageDays, measType });
  const measurement = {
    meas_id: `meas_${suffix}`, child_id: childId, ward_id: wardId, month_idx: 1, date: day, measured_at: measuredAt,
    age_days: ageDays, age_months: Number((ageDays / 30.4375).toFixed(1)), weight_kg: weight,
    len_ht_cm: height, meas_type: measType, muac_cm: muac, oedema: draft.oedema, z_wfh: z,
    is_practice: false, is_scripted: false, ...meta,
  };
  const doses = eligibleDoses(draft.dob, day).filter((dose) => draft.vaccines.includes(dose.dose_code));
  const vaccines = doses.map((dose) => ({
    child_id: childId, ward_id: wardId, vaccine: dose.dose_code,
    imm_id: `imm_${suffix}_${dose.dose_code}`, dose_name: dose.vaccine_name, due_age_months: dose.due_age_months,
    due: addDays(draft.dob, dose.due_days), given: null, status: "GIVEN", source: "CARD", recorded_by: userId,
    ...buildSyncMeta({ updated_at: time }),
  }));
  const illnesses = draft.illnesses.map((code) => ({
    ill_id: `ill_${suffix}_${code}`, child_id: childId, ward_id: wardId, type: code, start: day,
    severity: "UNKNOWN", source: "CAREGIVER_REPORT", ...buildSyncMeta({ updated_at: time }),
  }));
  const geo = measurementGeo(fix, household);
  const visit = {
    visit_id: `vis_${suffix}`, child_id: childId, ward_id: wardId, user_id: userId,
    planned: day, actual: day, type: "HOME_VISIT", outcome: "REGISTRATION", gps_status: geo,
    accuracy_m: fix?.accuracy_m ?? null, ...meta,
  };
  const records = {
    ...(existingHousehold ? {} : { households: [household] }),
    children: [child], measurements: [measurement], immunisation: vaccines, illness: illnesses, visits: [visit],
  };
  const payload = {
    registration_id: suffix, ward_id: wardId,
    household: existingHousehold ? { household_id: household.household_id } : {
      lat: household.lat, lon: household.lng, geo_accuracy_m: household.geo_accuracy_m,
      water_src: household.water_src, sanitation: household.sanitation,
    },
    child: identity,
    measurement: {
      measured_at: measuredAt, weight_kg: weight, length_or_height_cm: height,
      measurement_type: measType === "LENGTH" ? "RECUMBENT" : "STANDING", muac_cm: muac,
      oedema: draft.oedema, capture_mode: draft.captureMode || "MANUAL",
      geo_status: geo, accuracy_m: fix?.accuracy_m ?? null,
    },
    completed_vaccines: doses.map((dose) => dose.dose_code), recent_illness_14d: draft.illnesses,
  };
  return { childId, records, queue: queueRecord("child_onboarding", suffix, time, payload, records) };
}

async function storeChange(records, queue) {
  const stores = Object.keys(records).map((name) => db.table(name));
  await db.transaction("rw", [...stores, db.sync_queue], async () => {
    for (const table of stores) await table.bulkPut(records[table.name]);
    await db.sync_queue.put(queue);
  });
}

export async function saveRegistration(options) {
  const { childId, records, queue } = buildRegistration(options);
  await storeChange(records, queue);
  return childId;
}

export async function saveHouseholdLocation({ household, fix, reason, session }) {
  const timestamp = new Date().toISOString();
  const eventId = createUuid36();
  const expectedVersion = household.version ?? 1;
  const changed = {
    ...household, lat: fix.lat, lng: fix.lon, geo_accuracy_m: fix.accuracy_m, geo_updated_at: timestamp,
    geo_updated_by: session.userId, geo_update_reason: reason, updated_at: timestamp, version: expectedVersion + 1,
  };
  const payload = {
    household_id: household.household_id, ward_id: household.ward_id,
    change: { event_id: eventId, ...fix, reason, expected_version: expectedVersion },
  };
  const records = { households: [changed] };
  await storeChange(records, queueRecord("household_location_updates", eventId, timestamp, payload, records));
  invalidateHouseholdPosition(household.household_id);
}

export async function saveMigration({ child, day, reason }) {
  const timestamp = new Date().toISOString();
  const expectedVersion = child.version ?? 1;
  const changed = {
    ...child, status: "MIGRATED_OUT", migrated_on: day, migration_reason: reason.trim(),
    version: expectedVersion + 1, updated_at: timestamp,
  };
  const payload = {
    child_id: child.child_id, ward_id: child.ward_id,
    change: { enrollment_status: "MIGRATED_OUT", date: day, reason: reason.trim(), expected_version: expectedVersion },
  };
  const records = { children: [changed] };
  await storeChange(records, queueRecord("child_enrollment_updates", createUuid36(), timestamp, payload, records));
}
