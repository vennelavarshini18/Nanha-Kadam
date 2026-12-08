import { buildSyncMeta, createUuid36, db } from "../db/dexie.js";
import { familyCode, thrId } from "./thrIds.js";

export const FAMILY = "FAMILY_CODE_VERIFIED";
export const DOORSTEP = "DOORSTEP_DELIVERY_VERIFIED";
export const UNVERIFIED = "UNVERIFIED_AWW_ONLY";
export const PENDING = "PENDING_CALL";
export const RETRY = "NO_ANSWER_RETRY";
export const DISCREPANCY = "NOT_RECEIVED_DISCREPANCY";
export const CONFIRMED = "CONFIRMED_RECEIVED";
const rank = ["UNVERIFIED_PICKUP", "SILENT_DROPOFF", "HIGH_RISK_SAM_MAM", "RAPID_ENTRY_FLAG", "RANDOM_20_PCT"];

export function stockView(ledger, rations, day) {
  const month = day.slice(0, 7);
  const rows = ledger.filter((row) => !row.deleted_at && row.cycle_month <= month);
  const opening = rows.filter((row) => row.cycle_month < month).reduce((sum, row) => sum + row.packets_delta, 0);
  const cycle = rows.filter((row) => row.cycle_month === month);
  const batches = new Map();
  for (const row of rows) {
    if (row.batch_code === "UNALLOCATED") continue;
    const key = `${row.batch_code}/${row.product_type}`;
    const batch = batches.get(key) || {
      batch_code: row.batch_code, product_type: row.product_type, expiry_date: row.expiry_date, remaining_packets: 0,
    };
    batch.remaining_packets += row.packets_delta;
    batches.set(key, batch);
  }
  const active = [...batches.values()].filter((batch) => batch.remaining_packets > 0 && (!batch.expiry_date || batch.expiry_date >= day))
    .sort((a, b) => (a.expiry_date || "9999").localeCompare(b.expiry_date || "9999")
      || a.batch_code.localeCompare(b.batch_code) || a.product_type.localeCompare(b.product_type));
  const modes = new Map(rations.filter((row) => row.collected).map((row) => [row.stock_ledger_id, row.verification_mode]));
  const distributed = cycle.filter((row) => row.entry_type === "DISTRIBUTED");
  const receipts = cycle.filter((row) => row.entry_type === "DISPATCH_RECEIVED");
  const count = (selected) => selected.reduce((sum, row) => sum - row.packets_delta, 0);
  const closing = opening + cycle.reduce((sum, row) => sum + row.packets_delta, 0);
  const available = Math.max(0, Math.min(closing, active.reduce((sum, batch) => sum + batch.remaining_packets, 0)));
  const stockMarker = rows.filter((row) => ["STOCKOUT_DECLARED", "DISPATCH_RECEIVED"].includes(row.entry_type))
    .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)) || a.id.localeCompare(b.id)).at(-1);
  return {
    opening_packets: opening, remaining_balance: closing, available_packets: available, active_batches: active,
    received_packets: receipts.reduce((sum, row) => sum + row.packets_delta, 0),
    received_batches: new Set(receipts.map((row) => row.batch_code)).size,
    distributed_packets: count(distributed),
    verified_family_packets: count(distributed.filter((row) => modes.get(row.id) === FAMILY)),
    verified_doorstep_packets: count(distributed.filter((row) => modes.get(row.id) === DOORSTEP)),
    unverified_packets: count(distributed.filter((row) => ![FAMILY, DOORSTEP].includes(modes.get(row.id)))),
    stock_variance: -count(distributed.filter((row) => row.batch_code === "UNALLOCATED")),
    is_stockout: available === 0 || stockMarker?.entry_type === "STOCKOUT_DECLARED",
  };
}

async function wardRows(wardId) {
  return db.thr_stock_ledger.where("ward_id").equals(wardId).toArray();
}

function enqueue(table, meta, wardId, payload, localRecords, previousRecords = {}, command = {}) {
  return db.sync_queue.add({
    ...meta, queue_id: command.queueId || createUuid36(), table, ward_id: wardId, record_id: command.recordId || meta.client_uuid, payload,
    status: "PENDING", operation: "UPSERT", created_at: meta.updated_at,
    local_records: localRecords, previous_records: previousRecords,
  });
}

export async function saveStockReceipt({ wardId, day, session, batchCode, packets, expiry, product }) {
  const batch = batchCode.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{0,63}$/.test(batch) || batch === "UNALLOCATED"
    || !Number.isInteger(packets) || packets < 1 || packets > 100000 || !expiry || expiry < day) {
    throw new Error("Invalid receipt");
  }
  return db.transaction("rw", db.thr_stock_ledger, db.sync_queue, async () => {
    const rows = await wardRows(wardId);
    if (rows.some((row) => !row.deleted_at && row.entry_type === "DISPATCH_RECEIVED"
      && row.batch_code === batch && (row.expiry_date !== expiry || row.product_type !== product))) {
      throw new Error("Batch details do not match");
    }
    const meta = buildSyncMeta();
    const row = {
      ...meta, id: meta.client_uuid, ward_id: wardId, batch_code: batch, product_type: product,
      entry_type: "DISPATCH_RECEIVED", packets_delta: packets, expiry_date: expiry,
      balance_after: stockView(rows, [], day).remaining_balance + packets, cycle_month: day.slice(0, 7),
      recorded_by: session.userId, recorded_at: meta.updated_at,
    };
    await db.thr_stock_ledger.add(row);
    await enqueue("thr_stock_ledger", meta, wardId, { ...row, packets_received: packets, received_on: day },
      { thr_stock_ledger: [row] });
    return row;
  });
}

export async function saveStockout({ wardId, day, session }) {
  return db.transaction("rw", db.thr_stock_ledger, db.sync_queue, async () => {
    const meta = buildSyncMeta();
    const row = {
      ...meta, id: meta.client_uuid, ward_id: wardId, batch_code: "UNALLOCATED", product_type: "UNSPECIFIED",
      entry_type: "STOCKOUT_DECLARED", packets_delta: 0, cycle_month: day.slice(0, 7),
      balance_after: stockView(await wardRows(wardId), [], day).remaining_balance,
      recorded_by: session.userId, recorded_at: meta.updated_at,
    };
    await db.thr_stock_ledger.add(row);
    await enqueue("thr_stock_ledger", meta, wardId, { ...row, declared_on: day }, { thr_stock_ledger: [row] });
  });
}

export async function saveThrPickup({ child, day, code, doorstep, doorstepEligible, session, followup }) {
  const { child_id: childId, ward_id: wardId } = child;
  if (session.scope !== "AWW" || session.wardId !== wardId || child.deleted_at || child.is_practice || child.status === "MIGRATED_OUT") {
    throw new Error("Child is outside the active ward");
  }
  return db.transaction("rw", db.thr, db.households, db.thr_stock_ledger, db.sync_queue, async () => {
    const month = followup?.period || day.slice(0, 7);
    const current = await db.thr.get([childId, month]);
    if (current?.collected) return current;
    if (followup && !current) throw new Error("Previous ration cycle unavailable");
    if (current?.entitled === false) throw new Error("Child is not enrolled for this cycle");
    const household = await db.households.get(child.household_id);
    if (!household || household.deleted_at) throw new Error("Household unavailable");
    const stock = stockView(await wardRows(wardId), [], day);
    const batch = stock.available_packets ? stock.active_batches[0] : null;
    const id = thrId("distribution", childId, month);
    const meta = buildSyncMeta({ client_uuid: id });
    const verified = code === (household.family_ration_code || familyCode(child.household_id));
    const row = {
      ...current, child_id: childId, ward_id: wardId, period: month, entitled: true, collected: true,
      thr_id: current?.thr_id || thrId("pickup", childId, month), collected_on: day, packets_given: 1,
      miss_reason: null, stock_ledger_id: id, pickup_recorded_at: meta.updated_at,
      needs_review: !batch, verification_mode: verified ? FAMILY : doorstep && doorstepEligible ? DOORSTEP : UNVERIFIED,
    };
    const ledger = {
      ...meta, id, ward_id: wardId, child_id: childId, cycle_month: day.slice(0, 7), entry_type: "DISTRIBUTED",
      batch_code: batch?.batch_code || "UNALLOCATED", product_type: batch?.product_type || "UNSPECIFIED",
      expiry_date: batch?.expiry_date || null, packets_delta: -1, balance_after: stock.remaining_balance - 1,
      recorded_at: meta.updated_at, recorded_by: session.userId,
    };
    await db.thr.put(row);
    await db.thr_stock_ledger.add(ledger);
    const payload = {
      child_id: childId, ward_id: wardId, cycle_month: month, collected_on: day,
      entered_ration_code: verified ? code : null, doorstep_delivery: Boolean(doorstep),
    };
    await enqueue(followup ? "followup_events" : "thr_pickups", followup?.meta || meta, wardId,
      followup?.payload || payload, { thr: [row], thr_stock_ledger: [ledger] }, { thr: [current || null] }, followup);
    return row;
  });
}

export function localSample({ wardId, month, day, children, rations, risks, existing }) {
  const byChild = new Map(rations.filter((row) => row.period === month).map((row) => [row.child_id, row]));
  const existingByHousehold = new Map(existing.filter((row) => !row.deleted_at).map((row) => [row.household_id, row]));
  const riskByChild = new Map(risks.filter((row) => row.asof <= day).sort((a, b) => a.asof.localeCompare(b.asof))
    .map((row) => [row.child_id, row]));
  const candidates = new Map();
  for (const child of children) {
    if (child.is_practice || child.is_scripted || child.deleted_at || child.status === "MIGRATED_OUT" || child.dob > day) continue;
    const risk = riskByChild.get(child.child_id);
    const ration = byChild.get(child.child_id);
    const reason = ration?.collected && ration.verification_mode === UNVERIFIED ? rank[0]
      : risk?.l2_flags?.includes("SILENT_DROPOFF") ? rank[1]
      : ["RED", "YELLOW"].includes(risk?.tier) ? rank[2] : rank[4];
    const previous = candidates.get(child.household_id);
    const existingRow = existingByHousehold.get(child.household_id);
    if (previous && (previous.rank < rank.indexOf(reason)
      || (previous.rank === rank.indexOf(reason) && previous.child.child_id < child.child_id))) continue;
    candidates.set(child.household_id, { child, rank: rank.indexOf(reason), reason, ration, existingRow,
      draw: thrId("sample", wardId, month, child.household_id) });
  }
  const queue = [...candidates.values()].sort((a, b) =>
    Number(Boolean(b.existingRow && b.existingRow.status !== PENDING)) - Number(Boolean(a.existingRow && a.existingRow.status !== PENDING))
    || a.rank - b.rank || a.draw.localeCompare(b.draw));
  return queue.slice(0, Math.max(3, Math.ceil(queue.length / 5))).map(({ child, reason, ration, existingRow }) => ({
    id: thrId("callback", wardId, month, child.household_id), ward_id: wardId, child_id: child.child_id,
    household_id: child.household_id, cycle_month: month, selection_reason: reason,
    thr_event_id: ration?.thr_id, status: PENDING, callback_channel: "SUPERVISOR_CALL", version: 1,
    ...existingRow,
  }));
}

export async function saveCallback({ callback, status, session, day }) {
  return db.transaction("rw", db.thr_callbacks, db.thr, db.visit_followup_events, db.sync_queue, async () => {
    const existing = await db.thr_callbacks.get(callback.id);
    const source = existing || callback;
    if (session.scope !== "MUKHYA_SEVIKA" || source.deleted_at || ![PENDING, RETRY].includes(source.status)) {
      throw new Error("Callback is unavailable");
    }
    const meta = buildSyncMeta({ client_uuid: source.id, version: source.version + 1 });
    const row = { ...source, ...meta, status, callback_channel: "SUPERVISOR_CALL",
      resolved_by: session.userId, resolved_at: meta.updated_at };
    const local = { thr_callbacks: [row] };
    const previous = { thr_callbacks: [existing || null] };
    await db.thr_callbacks.put(row);
    if (status === DISCREPANCY) {
      const ration = await db.thr.get([source.child_id, source.cycle_month]);
      if (ration?.collected) {
        const flagged = { ...ration, needs_review: true, pickup_recorded_at: meta.updated_at };
        await db.thr.put(flagged);
        local.thr = [flagged];
        previous.thr = [ration];
      }
      const ticket = thrId("investigation", source.id);
      const due = new Date(Date.parse(day) + 2 * 86400000).toISOString().slice(0, 10);
      const task = {
        ...buildSyncMeta({ client_uuid: ticket, updated_at: meta.updated_at }),
        event_id: ticket, followup_id: ticket, stage: "REPORTED",
        child_id: source.child_id, ward_id: source.ward_id, actor_id: session.userId,
        note: "Family reported missing ration / परिवार ने बताया कि राशन नहीं मिला।",
        task: "Check the family and batch records / परिवार और बैच के रिकॉर्ड जाँचें।", due,
      };
      await db.visit_followup_events.put(task);
      local.visit_followup_events = [task];
    }
    await enqueue("thr_callbacks", meta, source.ward_id, {
      ward_id: source.ward_id, cycle_month: source.cycle_month, status, expected_version: source.version,
    }, local, previous);
  });
}
