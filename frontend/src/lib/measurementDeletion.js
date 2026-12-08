import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";

export async function queueMeasurementDeletion(original, session, storage = db) {
  if (!session || (session.scope === "AWW" && session.wardId !== original.ward_id)) {
    throw new Error("MEASUREMENT_NOT_IN_SCOPE");
  }
  const now = new Date().toISOString();
  return storage.transaction("rw", storage.measurements, storage.children, storage.sync_queue, async () => {
    const current = await storage.measurements.get(original.meas_id);
    const child = current && await storage.children.get(current.child_id);
    if (!child || child.deleted_at || child.status === "MIGRATED_OUT"
      || (session.scope === "AWW" && child.ward_id !== session.wardId)
      || current.deleted_at || current.version !== original.version
      || current.updated_at !== original.updated_at || current.client_uuid !== original.client_uuid) {
      return false;
    }
    const version = current.version ?? 1;
    const meta = buildSyncMeta({
      client_uuid: current.client_uuid, version: version + 1, updated_at: now, deleted_at: now,
    });
    await storage.measurements.put({ ...current, ...meta });
    await storage.sync_queue.put({
      queue_id: createId(ID_PREFIXES.sync_queue), table: "measurements", record_id: current.meas_id,
      ward_id: child.ward_id, operation: "DELETE", status: "PENDING", created_at: now,
      payload: {
        meas_id: current.meas_id, child_id: child.child_id, ward_id: child.ward_id, date: current.date,
        weight_kg: current.weight_kg, len_ht_cm: current.len_ht_cm, muac_cm: current.muac_cm,
        deletion_base_version: version,
      },
      ...meta,
    });
    await storage.sync_queue.where("record_id").equals(current.meas_id).filter(
      (row) => row.table === "measurements" && row.status === "CONFLICT",
    ).modify({ status: "SUPERSEDED" });
    return true;
  });
}
