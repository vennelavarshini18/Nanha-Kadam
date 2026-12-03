import Dexie from "dexie";

export const schemaVersion = "0.1.0";
export const db = new Dexie("NanhaKadamDB");

db.version(1).stores({
  metadata: "key",
  children: "++id, client_uuid, updated_at, version, deleted_at",
  measurements: "++id, client_uuid, updated_at, version, deleted_at",
  actions: "++id, client_uuid, updated_at, version, deleted_at",
  sync_queue: "++id, client_uuid, updated_at, version, deleted_at",
}).upgrade((transaction) =>
  transaction.table("metadata").put({ key: "schema_version", value: schemaVersion }),
);
