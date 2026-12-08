import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { buildSyncMeta, db } from "../db/dexie.js";
import { apiUrl, getAuthToken, resolveUserId } from "./syncClient.js";

export async function askFieldAssistant(path, payload, session) {
  const token = await getAuthToken(session);
  const response = await fetch(apiUrl(`/api/v1/field-assist/${path}`), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw new Error(`Field assistant unavailable (${response.status})`);
  return response.json();
}

export function useFieldSpeech(lang, onTranscript, onError) {
  const [listening, setListening] = useState(false);
  const recording = useRef(null);
  const SpeechRecognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  useEffect(() => () => {
    if (recording.current) {
      recording.current.onend = recording.current.onerror = recording.current.onresult = null;
      recording.current.abort();
    }
  }, []);

  function cancel() {
    const recognition = recording.current;
    if (!recognition) return;
    recording.current = null;
    recognition.onend = recognition.onerror = recognition.onresult = null;
    recognition.abort();
    setListening(false);
  }

  function start() {
    if (!SpeechRecognition || recording.current) return;
    const recognition = new SpeechRecognition();
    recognition.lang = lang === "en" ? "en-IN" : "hi-IN";
    recognition.onresult = (event) => {
      const text = event.results?.[0]?.[0]?.transcript;
      if (text) onTranscript(text.slice(0, 500));
    };
    recognition.onerror = onError;
    recognition.onend = () => {
      recording.current = null;
      setListening(false);
    };
    recording.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      recording.current = null;
      onError();
    }
  }
  return { available: Boolean(SpeechRecognition), listening, start, cancel };
}

export function useFollowups(childId = null) {
  return useLiveQuery(async () => {
    const events = await (childId
      ? db.visit_followup_events.where("child_id").equals(childId).toArray()
      : db.visit_followup_events.toArray());
    const unsynced = await db.sync_queue.where("status").anyOf("PENDING", "CONFLICT").toArray();
    const states = new Map(unsynced.filter((row) => row.table === "visit_followup_events")
      .map((row) => [row.record_id, row.status]));
    const grouped = new Map();
    const conflicts = events.filter((event) => states.get(event.event_id) === "CONFLICT");
    for (const event of events) {
      if (event.deleted_at || states.get(event.event_id) === "CONFLICT") continue;
      if (!grouped.has(event.followup_id)) grouped.set(event.followup_id, {});
      grouped.get(event.followup_id)[event.stage] = {
        ...event, pending: states.get(event.event_id) === "PENDING",
      };
    }
    const items = Array.from(grouped.values()).filter((item) => item.REPORTED)
      .sort((a, b) => b.REPORTED.updated_at.localeCompare(a.REPORTED.updated_at));
    return { items, conflicts };
  }, [childId], { items: [], conflicts: [] });
}

export async function saveFollowupEvent({ child, followupId, stage, session, note, task = null, due = null, owner = null }) {
  const meta = buildSyncMeta();
  const event = {
    event_id: meta.client_uuid,
    followup_id: followupId || meta.client_uuid,
    stage,
    child_id: child.child_id,
    ward_id: child.ward_id,
    actor_id: resolveUserId(session),
    note: note.trim(),
    task: task?.trim() || null,
    due,
    owner,
    ...meta,
  };
  await db.transaction("rw", db.visit_followup_events, db.sync_queue, async () => {
    const existing = await db.visit_followup_events.where("followup_id").equals(event.followup_id).toArray();
    for (const prior of existing.filter((row) => row.stage === stage)) {
      const queueItem = await db.sync_queue.get(prior.event_id);
      if (queueItem?.status !== "CONFLICT") throw new Error("This step is already recorded.");
      await db.sync_queue.delete(prior.event_id);
      await db.visit_followup_events.delete(prior.event_id);
    }
    await db.visit_followup_events.add(event);
    await db.sync_queue.add({
      queue_id: event.event_id, record_id: event.event_id, table: "visit_followup_events",
      operation: "UPSERT", payload: event, status: "PENDING", created_at: meta.updated_at, ...meta,
    });
  });
}
