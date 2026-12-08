import { saveThrPickup } from "../lib/thrLifecycle.js";
import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, buildSyncMeta } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";

const actions = {
  CHECK_STOCK: ["केंद्र में पोषाहार की उपलब्धता जाँचें", "Check ration availability at the centre"],
  CONTACT_FAMILY: ["पोषाहार लेने के लिए परिवार से संपर्क करें", "Contact the family about ration pickup"],
  VERIFY_PICKUP: ["पोषाहार वितरण रिकॉर्ड जाँचें", "Verify the ration pickup record"],
  USE_EXISTING: ["पहले से खुले पोषाहार कार्य को आगे बढ़ाएँ", "Continue the existing ration task"],
  VERIFY_WEIGHING: ["वजन सत्र की जाँच पूरी करें", "Complete the weighing session verification"],
  CLOSE: ["सबूत देखकर फॉलो-अप पूरा करें", "Confirm the evidence and close the follow-up"],
};
const facts = {
  MISSED_PICKUPS: ["लगातार छूटे पोषाहार वितरण", "Consecutive missed pickups"],
  PICKUP_RECORDED: ["पोषाहार लिया गया", "Pickup recorded"],
  PICKUP_CONFIRMED: ["कार्यकर्ता ने पोषाहार लेने की पुष्टि की", "Worker confirmed pickup"],
  FAMILY_BARRIER_RECORDED: ["परिवार से जुड़ा कारण दर्ज है", "A family barrier was recorded"],
  PICKUP_REASON_UNKNOWN: ["पोषाहार छूटने का कारण मालूम नहीं", "Pickup reason is unclear"],
  STOCKOUT_RECORDED: ["केंद्र में स्टॉक की कमी दर्ज है", "Centre stockout recorded"],
  STOCKOUT_REPORTED: ["केंद्र ने स्टॉक की कमी बताई", "Centre reported a stockout"],
  STOCK_AVAILABLE: ["स्टॉक उपलब्ध होने का रिकॉर्ड है", "Stock availability recorded"],
  STOCK_UNKNOWN: ["स्टॉक की स्थिति मालूम नहीं", "Stock status is unknown"],
  EXISTING_THR_TASK: ["पोषाहार का कार्य पहले से खुला है", "A ration task is already open"],
  NO_THR_TASK: ["पोषाहार का कोई खुला कार्य नहीं", "No open ration task found"],
  LAST_VISIT_NOTE: ["हाल का आशा नोट उपलब्ध है", "A recent ASHA note is available"],
  NO_RECENT_VISIT_NOTE: ["हाल का आशा नोट नहीं मिला", "No recent ASHA note found"],
  REPEAT_WEIGHTS_SAVED: ["दोबारा वजन दर्ज हैं", "Repeat weights were recorded"],
  REPEAT_WEIGHTS_PENDING: ["दोबारा वजन की जाँच बाकी है", "Repeat weights are still pending"],
};
const tools = {
  READ_THR_HISTORY: ["पोषाहार रिकॉर्ड", "Ration history"],
  CHECK_CENTRE_STOCK: ["केंद्र का स्टॉक", "Centre stock"],
  FIND_EXISTING_TASK: ["पहले से खुले कार्य", "Existing tasks"],
  READ_LAST_VISIT: ["पिछली गृह भेंट", "Recent visit evidence"],
  READ_WEIGHING_CHECK: ["वजन सत्र की जाँच", "Weighing verification"],
};

async function getReview(path, session, signal) {
  const token = await getAuthToken(session);
  const response = await fetch(apiUrl(path), {
    cache: "no-store", headers: { Authorization: `Bearer ${token}` }, signal,
  });
  if (!response.ok) throw new Error(`Follow-up review ${response.status}`);
  return response.json();
}

async function queueEvent(caseRow, kind, asof, plan, session) {
  const eventId = kind === "APPROVE" ? caseRow.approval_id : caseRow.observation_ids[kind];
  const meta = buildSyncMeta();
  const payload = {
    event_id: eventId, ward_id: caseRow.ward_id, case_id: caseRow.case_id, kind, asof,
    fingerprint: caseRow.fingerprint,
    ...(kind === "APPROVE" ? { action: plan.action, tools: plan.tools } : {}),
  };
  const queueId = `followup_${eventId}`;
  const episode = caseRow.tools.READ_THR_HISTORY?.[0]?.ref;
  if (kind === "PICKUP_CONFIRMED" && episode && caseRow.case_id.startsWith("thr:")) {
    const queued = await db.sync_queue.get(queueId);
    if (queued?.status === "PENDING" || queued?.status === "SYNCED") return;
    const child = await db.children.get(caseRow.case_id.slice(4));
    if (child) {
      try {
        const row = await saveThrPickup({
          child, session, day: asof, code: "",
          followup: { period: episode, meta, payload, queueId, recordId: eventId },
        });
        if (row) return;
      } catch {
        // Retain the observation in the existing outbox when its source records are missing on this device.
      }
    }
  }
  await db.transaction("rw", db.sync_queue, async () => {
    const queued = await db.sync_queue.get(queueId);
    if (queued?.status === "PENDING" || queued?.status === "SYNCED") return;
    await db.sync_queue.put({
      queue_id: `followup_${eventId}`,
      table: "followup_events", record_id: eventId, ward_id: caseRow.ward_id,
      operation: "INSERT", status: "PENDING", created_at: meta.updated_at, ...meta, payload,
    });
  });
}

function label(map, key, tr) {
  const text = map[key];
  return text ? tr(...text) : key;
}

export default function FollowupAgent({ session, asof, onClose, onSelectChild, onStartVhsnd, onRefresh }) {
  const { tr } = useLang();
  const [cases, setCases] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [plan, setPlan] = useState(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [loading, setLoading] = useState(true);
  const [planning, setPlanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const cacheKey = `followups:${session.userId}:${session.wardId}:${asof}`;
  const queue = useLiveQuery(async () => {
    const rows = await db.sync_queue.where("table").equals("followup_events").toArray();
    return rows.filter((row) => row.ward_id === session.wardId);
  }, [session.wardId], []);
  const evidenceRevision = useLiveQuery(async () => {
    const read = (table) => db.table(table).where("ward_id").equals(session.wardId).toArray();
    const rows = await Promise.all(["followup_events", "supply_reports", "vhsnd_weight_checks"].map(read));
    return rows.map((group) => group.map((row) => `${row.client_uuid}:${row.version}:${row.updated_at}`).sort().join(",")).join("|");
  }, [session.wardId]);
  const current = cases.find((item) => item.case_id === selectedId) ?? cases[0];
  const caseFingerprint = current?.fingerprint;
  const caseId = current?.case_id;
  const caseStatus = current?.status;

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function refresh() {
      if (busy || controller.signal.aborted) return;
      busy = true;
      try {
        if (navigator.onLine) {
          const data = await getReview(`/api/v1/followups?${new URLSearchParams({ asof })}`, session, controller.signal);
          if (controller.signal.aborted) return;
          setCases(data.cases);
          await db.meta.put({ key: cacheKey, value: data.cases });
          if (!controller.signal.aborted) setError(false);
        } else {
          const cached = await db.meta.get(cacheKey);
          if (!controller.signal.aborted) setCases(cached?.value ?? []);
        }
      } catch {
        if (!controller.signal.aborted) {
          const cached = await db.meta.get(cacheKey);
          if (!controller.signal.aborted) {
            setCases(cached?.value ?? []);
            setError(true);
          }
        }
      } finally {
        busy = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [asof, cacheKey, evidenceRevision, online, revision, session]);

  useEffect(() => {
    const controller = new AbortController();
    if (!online || !caseId || caseStatus !== "REVIEW") {
      setPlanning(false);
      return () => controller.abort();
    }
    setPlanning(true);
    const params = new URLSearchParams({ asof, case_id: caseId, fingerprint: caseFingerprint });
    getReview(`/api/v1/followups/plan?${params}`, session, controller.signal)
      .then((value) => { if (!controller.signal.aborted) setPlan(value); })
      .catch(() => { if (!controller.signal.aborted) setPlan(null); })
      .finally(() => { if (!controller.signal.aborted) setPlanning(false); });
    return () => controller.abort();
  }, [asof, caseId, caseFingerprint, caseStatus, online, session, attempt]);

  const decision = current?.history.filter((event) => event.kind === "APPROVE").at(-1);
  const due = caseStatus === "ACTIVE" ? decision?.due : current?.proposed_due;
  const owner = caseStatus === "ACTIVE" ? decision?.actor_id : session.userId;
  const draft = current && plan?.fingerprint === caseFingerprint ? plan : current && {
    action: current.allowed[0], mode: "RULES", tools: Object.keys(current.tools),
  };
  const acknowledged = new Set(current?.history.map((event) => event.event_id));
  const queued = queue.filter((row) => row.payload?.case_id === caseId &&
    row.payload.fingerprint === caseFingerprint && !acknowledged.has(row.record_id));
  const pending = queued.some((row) => row.status === "PENDING" || row.status === "SYNCED");
  const conflict = queued.some((row) => row.status === "CONFLICT");

  async function save(kind) {
    if (!current || pending || saving) return;
    setSaving(true);
    setError(false);
    try {
      await queueEvent(current, kind, asof, draft, session);
      await onRefresh();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
      setRevision((value) => value + 1);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="sheet stack" role="dialog" aria-modal="true" aria-labelledby="followup-title"
        onClick={(event) => event.stopPropagation()} style={{ maxHeight: "85dvh", overflowY: "auto" }}>
        <div className="row-between">
          <h2 id="followup-title">{tr("फॉलो-अप सहायक", "Follow-up Agent")}</h2>
          <button type="button" className="secondary-btn" onClick={onClose}>{tr("बंद करें", "Close")}</button>
        </div>
        <p className="muted">
          {online
            ? tr("रिकॉर्ड बदलने पर सुझाव अपने आप फिर जाँचे जाते हैं।", "Suggestions are reviewed automatically as records change.")
            : tr("ऑफ़लाइन · सहेजी गई समीक्षा। बदलाव बाद में सिंक होंगे।", "Offline · saved review. Changes sync when you reconnect.")}
        </p>
        {error && <p role="status">{tr("नवीनतम रिकॉर्ड नहीं मिल सके। फिर कोशिश करें।", "Could not refresh the review. Try again.")}</p>}
        {loading ? <p role="status">{tr("रिकॉर्ड देख रहे हैं…", "Reviewing records…")}</p> : !current ? (
          <p>{online ? tr("अभी कोई फॉलो-अप नहीं मिला।", "No follow-ups found.") : tr("इस डिवाइस पर कोई समीक्षा सहेजी नहीं गई है।", "No review is saved on this device.")}</p>
        ) : (
          <>
            <label className="stack">
              {tr("फॉलो-अप चुनें", "Choose a follow-up")}
              <select value={current.case_id} onChange={(event) => setSelectedId(event.target.value)}>
                {cases.map((item) => <option key={item.case_id} value={item.case_id}>
                  {item.label} · {item.case_id.startsWith("thr:") ? tr("पोषाहार", "Ration") : tr("वजन जाँच", "Weighing")}
                  {item.status === "CLOSED" ? tr(" · पूरा", " · closed") : ""}
                </option>)}
              </select>
            </label>
            <div className="action-box stack" aria-live="polite">
              <strong>{current.status === "REVIEW" ? tr("सुझाया गया अगला काम", "Proposed next action") :
                current.status === "CLOSED" ? tr("पूरा हुआ", "Closed") : tr("मंज़ूर काम", "Approved task")}</strong>
              <p>{label(actions, current.status === "REVIEW" ? draft.action : decision?.action, tr)}</p>
              {current.status === "REVIEW" && (
                <small>{planning ? tr("AI सबूत देख रहा है…", "AI is reviewing the evidence…") :
                  draft.mode === "AI" ? tr("AI ने सुझाव दिया", "AI reviewed") : tr("रिकॉर्ड-आधारित सुझाव", "Evidence rules")}</small>
              )}
              {(current.status === "ACTIVE" || (draft.action !== "CLOSE" && current.status === "REVIEW")) &&
                <small>
                  {current.status === "REVIEW" ? tr("आपको सौंपने का सुझाव", "Proposed owner: you") :
                    owner === session.userId ? tr("आपको सौंपा गया", "Assigned to you") : `${tr("सौंपा गया", "Assigned to")} ${owner}`}
                  {due && ` · ${tr("नियत", "Due")} ${due}`}
                </small>}
              {pending && <small role="status">{tr("सिंक की पुष्टि बाकी है।", "Waiting for sync confirmation.")}</small>}
              {conflict && <small role="status">{tr("बदलाव स्वीकार नहीं हुआ। नवीनतम सबूत जाँचें।", "Change was not accepted. Review the latest evidence.")}</small>}
              {current.status === "REVIEW" && (
                <button type="button" className="primary-btn" disabled={pending || saving || planning} onClick={() => save("APPROVE")}>
                  {draft.action === "CLOSE" ? tr("पूरा करने की पुष्टि", "Confirm closure") : tr("काम मंज़ूर करें", "Approve task")}
                </button>
              )}
              {current.status === "ACTIVE" && decision?.action === "CHECK_STOCK" && (
                <button type="button" className="secondary-btn" disabled={pending || saving} onClick={() => save("STOCK_AVAILABLE")}>
                  {tr("स्टॉक उपलब्ध है", "Record stock available")}
                </button>
              )}
              {current.status === "ACTIVE" && ["CONTACT_FAMILY", "VERIFY_PICKUP", "USE_EXISTING"].includes(decision?.action) && (
                <button type="button" className="secondary-btn" disabled={pending || saving} onClick={() => save("PICKUP_CONFIRMED")}>
                  {tr("पोषाहार लिया गया", "Record confirmed pickup")}
                </button>
              )}
              {caseId.startsWith("thr:") && onSelectChild && (
                <button type="button" className="secondary-btn" onClick={() => { onClose(); onSelectChild(caseId.slice(4)); }}>
                  {tr("बच्चे का रिकॉर्ड", "Open child record")}
                </button>
              )}
              {caseId.startsWith("weigh:") && onStartVhsnd && current.status !== "CLOSED" && (
                <button type="button" className="secondary-btn" onClick={() => { onClose(); onStartVhsnd(); }}>
                  {tr("वजन सत्र खोलें", "Open batch weighing")}
                </button>
              )}
            </div>
            <details open>
              <summary>{tr("एजेंट ने क्या देखा", "Evidence the agent checked")}</summary>
              <ul>
                {draft.tools.flatMap((tool) => current.tools[tool].map((fact, index) => (
                  <li key={`${tool}-${index}`}>
                    {label(tools, tool, tr)} · {label(facts, fact.code, tr)}{fact.value != null ? ` (${fact.value})` : ""}
                    {fact.ref && <small className="muted"> · {fact.ref}</small>}
                  </li>
                )))}
              </ul>
            </details>
            {current.history.length > 0 && (
              <details>
                <summary>{tr("फॉलो-अप का इतिहास", "Follow-up history")}</summary>
                <ul>{current.history.map((event) => (
                  <li key={event.event_id}>
                    {event.action ? label(actions, event.action, tr) : label(facts, event.kind, tr)}
                    {" · "}{event.at.slice(0, 10)} · {event.actor_id}
                    {event.previous_evidence?.length > 0 && (
                      <small className="block muted">{event.previous_evidence.map((fact) => label(facts, fact.code, tr)).join(" · ")}</small>
                    )}
                  </li>
                ))}</ul>
              </details>
            )}
          </>
        )}
        <button type="button" className="secondary-btn" onClick={() => {
          setRevision((value) => value + 1);
          setAttempt((value) => value + 1);
        }}>{tr("फिर जाँचें", "Refresh evidence")}</button>
      </section>
    </div>
  );
}
