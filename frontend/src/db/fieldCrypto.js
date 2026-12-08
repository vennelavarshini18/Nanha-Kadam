const PREFIX = "enc:v1:";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const fields = {
  "users": "name name_hi phone_masked",
  "households": "head_name head_name_hi",
  "children": "name name_hi mother_name father_or_guardian_name caregiver_phone migration_reason",
  "measurement_audit": "edited_from guardian_msg",
  "measurements": "edited_from guardian_msg",
  "asha_notes": "text_hi",
  "actions": "override_note",
  "referrals": "criteria",
  "visits": "outcome",
  "centre_day": "closed_reason",
  "supply_reports": "note",
  "vhsnd_session": "scale_label",
  "dq_events": "resolution",
  "impact_verification": "praise_note",
  "visit_followup_events": "note task",
  "voice_log": "transcript_hi",
  "maternal_beneficiaries": "name name_hi gestation_or_postpartum_label gestation_or_postpartum_label_hi reason_en reason_hi anc_pnc_status thr_status",
  "pregnant_women": "name name_hi delivery_hospital emergency_transport asha_name asha_phone preview_en preview_hi",
  "lactating_mothers": "name name_hi linked_child_name preview_en preview_hi",
  "practice_children": "name name_hi mother_name father_or_guardian_name caregiver_phone migration_reason",
  "practice_actions": "override_note"
};

const fromBase64 = (value) => Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
const toBase64 = (value) => btoa(Array.from(value, (byte) => String.fromCharCode(byte)).join(""));

export function generateFieldKey() {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encryptText(key, context, text) {
  if (text == null) return text;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, encoder.encode(text),
  ));
  const joined = new Uint8Array(iv.length + encrypted.length);
  joined.set(iv);
  joined.set(encrypted, iv.length);
  return PREFIX + toBase64(joined);
}

export async function decryptText(key, context, text) {
  if (text == null || !text.startsWith("enc:")) return text;
  try {
    if (!text.startsWith(PREFIX)) throw new Error();
    const bytes = fromBase64(text.slice(PREFIX.length));
    return decoder.decode(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(context) },
      key, bytes.slice(12),
    ));
  } catch {
    throw new Error("Offline field authentication failed");
  }
}

export function isProtectedStore(table) {
  return Object.hasOwn(fields, table) || ["meta", "sync_queue"].includes(table);
}

export async function transformRecord(table, row, key, account, direction, path = table) {
  if (!row || !isProtectedStore(table)) return row;
  const output = { ...row };
  const transform = (name, value) => {
    if (value == null) return value;
    if (!key) throw new Error("Offline records are locked");
    const context = JSON.stringify([account, path, name]);
    return direction(key, context, value);
  };
  if (table === "meta") {
    if (row.key === "auth_token" && row.value?.token != null) {
      output.value = { ...row.value, token: await transform(row.key, row.value.token) };
    } else if (row.key.startsWith("followups:") && row.value != null) {
      output.value = direction === encryptText
        ? await transform(row.key, JSON.stringify(row.value))
        : typeof row.value === "string" ? JSON.parse(await transform(row.key, row.value)) : row.value;
    }
    return output;
  }
  if (table === "sync_queue") {
    const nested = (name, store, record) =>
      transformRecord(store, record, key, account, direction, `${path}.${name}.${store}`);
    if (row.payload && row.table === "child_onboarding") {
      output.payload = {
        ...row.payload,
        child: await nested("payload.child", "children", row.payload.child),
        household: await nested("payload.household", "households", row.payload.household),
      };
    } else if (row.payload && row.table === "child_enrollment_updates" && row.payload.change) {
      output.payload = { ...row.payload, change: { ...row.payload.change } };
      if (typeof row.payload.change.reason === "string") {
        output.payload.change.reason = await transform("payload.change.reason", row.payload.change.reason);
      }
    } else if (row.payload && row.table === "action_done") {
      output.payload = { ...row.payload };
      for (const field of ["notes", "override_note"]) {
        if (typeof row.payload[field] === "string") {
          output.payload[field] = await transform(`payload.${field}`, row.payload[field]);
        }
      }
    } else if (row.payload) {
      output.payload = await nested("payload", row.table, row.payload);
    }
    if (row.local_audit) output.local_audit = await nested("local_audit", "measurement_audit", row.local_audit);
    if (row.local_records) {
      output.local_records = Object.fromEntries(await Promise.all(Object.entries(row.local_records).map(
        async ([store, records]) => [store, await Promise.all(records.map((record) => nested("local_records", store, record)))],
      )));
    }
    return output;
  }
  await Promise.all((fields[table] || "").split(" ").map(async (name) => {
    if (typeof row[name] === "string") output[name] = await transform(name, row[name]);
  }));
  const listField = { asha_notes: "tags", lactating_mothers: "lactation_issues" }[table];
  if (listField && Array.isArray(row[listField])) {
    output[listField] = await Promise.all(row[listField].map((value) => transform(listField, value)));
  }
  return output;
}

export function fieldEncryptionMiddleware(waitFor, getContext) {
  return {
    stack: "dbcore",
    name: "field-encryption",
    create(core) {
      return {
        ...core,
        table(name) {
          const table = core.table(name);
          if (!isProtectedStore(name)) return table;
          function transform(row, direction) {
            const { key, account } = getContext();
            return transformRecord(name, row, key, account, direction);
          }
          const read = (row) => transform(row, decryptText);
          return {
            ...table,
            get: (request) => table.get(request).then((row) => waitFor(read(row))),
            getMany: (request) => table.getMany(request).then((rows) => waitFor(Promise.all(rows.map(read)))),
            query: (request) => table.query(request).then((result) => request.values
              ? waitFor(Promise.all(result.result.map(read))).then((rows) => ({ ...result, result: rows }))
              : result),
            mutate(request) {
              if (!request.values) return table.mutate(request);
              return waitFor(Promise.all(request.values.map((row) => transform(row, encryptText))))
                .then((values) => table.mutate({ ...request, values }));
            },
            openCursor(request) {
              return table.openCursor(request).then((cursor) => {
                if (!cursor || !request.values) return cursor;
                let value;
                return new Proxy(cursor, {
                  get(target, property) {
                    if (property === "value") return value;
                    if (property === "start") return (callback) => target.start(() => {
                      waitFor(read(target.value)).then((row) => {
                        value = row;
                        callback();
                      }).catch((error) => target.fail(error));
                    });
                    const member = Reflect.get(target, property, target);
                    return typeof member === "function" ? member.bind(target) : member;
                  },
                });
              });
            },
          };
        },
      };
    },
  };
}
