import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db, resolveLastWriteWins } from "../db/dexie.js";
import { indiaDate } from "../lib/calendarDate.js";
import { useLang } from "../lib/i18n.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import { familyCode } from "../lib/thrIds.js";
import {
  CONFIRMED, DISCREPANCY, DOORSTEP, FAMILY, PENDING, RETRY, UNVERIFIED,
  localSample, saveCallback, saveStockout, saveStockReceipt, saveThrPickup, stockView,
} from "../lib/thrLifecycle.js";
import "./thrLifecycle.css";

function modeLabel(mode, tr) {
  if (mode === FAMILY) return tr("परिवार द्वारा सत्यापित", "Family Verified");
  if (mode === DOORSTEP) return tr("घर पर वितरण सत्यापित", "Doorstep Verified");
  if (mode === UNVERIFIED) return tr("असत्यापित · 20% कॉल नमूने के लिए पात्र", "Unverified · Eligible for the 20% Callback");
  return tr("कोड से सत्यापित वितरण दर्ज नहीं", "No code-verified pickup recorded");
}

export function HouseholdRationCode({ household }) {
  const { tr } = useLang();
  if (!household?.household_id) return null;
  return (
    <p className="thr-code">
      <span>{tr("परिवार राशन कोड (MCP कार्ड पर लिखें)", "Family Ration Code (write on MCP card)")}</span>
      <strong dir="ltr">{household.family_ration_code || familyCode(household.household_id)}</strong>
    </p>
  );
}

export function ThrPickupForm({ child, household, asof, session, doorstepEligible, onRefresh }) {
  const { tr } = useLang();
  const month = asof.slice(0, 7);
  const existing = useLiveQuery(() => db.thr.get([child.child_id, month]), [child.child_id, month], null);
  const [code, setCode] = useState("");
  const [doorstep, setDoorstep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const matches = Boolean(household && code && code === (household.family_ration_code || familyCode(household.household_id)));

  async function save(useCode, useDoorstep = false) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await saveThrPickup({ child, session, day: asof, code: useCode, doorstep: useDoorstep, doorstepEligible });
    } catch {
      setMessage(tr("वितरण सहेजा नहीं जा सका। रिकॉर्ड जाँचकर फिर कोशिश करें।", "Could not save the pickup. Check the record and try again."));
      return;
    } finally {
      setBusy(false);
    }
    void onRefresh?.();
  }

  if (existing?.collected) return (
    <div className="thr-pickup">
      <strong>{tr("इस चक्र का राशन दर्ज है", "Pickup recorded for this cycle")}</strong>
      <span className={`thr-pill ${!existing.verification_mode || existing.verification_mode === UNVERIFIED ? "thr-pill--sand" : ""}`}>
        {modeLabel(existing.verification_mode, tr)}
      </span>
      {existing.needs_review && <span className="thr-pill thr-pill--crimson">{tr("रिकॉर्ड की जाँच बाकी", "Needs review")}</span>}
    </div>
  );
  return (
    <div className="thr-pickup">
      <label className="field">
        {tr("परिवार कोड दर्ज करें", "Enter the 4-digit Family Ration Code")}
        <input className="plain-input" inputMode="numeric" autoComplete="off" maxLength={4} value={code}
          onChange={(event) => setCode(event.target.value.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x966)).replace(/\D/g, ""))} />
      </label>
      {matches && <span role="status" className="thr-pill">{modeLabel(FAMILY, tr)}</span>}
      {code.length === 4 && !matches && <p className="muted">{tr(
        "कोड मेल नहीं खाता। कोड सुधारें या असत्यापित वितरण सहेजें।",
        "The code does not match. Re-enter it or save the pickup as unverified.",
      )}</p>}
      {doorstepEligible && (
        <label className="thr-check">
          <input type="checkbox" checked={doorstep} onChange={(event) => setDoorstep(event.target.checked)} />
          {tr("राशन घर पर दिया और प्राप्ति की पुष्टि हुई", "Delivered at the doorstep and receipt confirmed")}
        </label>
      )}
      <div className="thr-buttons">
        {(matches || doorstep) && <button className="thr-button" type="button" disabled={busy}
          onClick={() => save(matches ? code : "", doorstep)}>{tr("सत्यापित वितरण सहेजें", "Save verified pickup")}</button>}
        <button className="thr-button thr-button--secondary" type="button" disabled={busy}
          onClick={() => save("")}>{tr("कोड उपलब्ध नहीं · असत्यापित सहेजें", "Code unavailable · Save Unverified")}</button>
      </div>
      {message && <p role="alert">{message}</p>}
    </div>
  );
}

function ReceiptDrawer({ wardId, asof, session, onRefresh }) {
  const { tr } = useLang();
  const [batchCode, setBatchCode] = useState("");
  const [packets, setPackets] = useState("");
  const [expiry, setExpiry] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await saveStockReceipt({ wardId, day: asof, session, batchCode, packets: Number(packets), expiry, product: "BAL_PUSHTIK_KHICHDI" });
      setBatchCode(""); setPackets(""); setExpiry("");
      setMessage(tr("स्टॉक प्राप्ति सहेजी गई।", "Stock receipt saved."));
      void onRefresh?.();
    } catch {
      setMessage(tr("बैच, मात्रा और समाप्ति की तारीख जाँचें।", "Check the batch, quantity and expiry."));
    } finally {
      setBusy(false);
    }
  }
  async function declare() {
    setBusy(true);
    try {
      await saveStockout({ wardId, day: asof, session });
      setMessage(tr("स्टॉक की कमी दर्ज हुई।", "Stockout declared."));
      void onRefresh?.();
    } catch {
      setMessage(tr("स्टॉक की कमी दर्ज नहीं हो सकी।", "Could not declare a stockout."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="thr-drawer">
      <summary>{tr("राशन स्टॉक प्राप्त करें", "Receive THR Stock")}</summary>
      <form className="stack" onSubmit={submit}>
        <label className="field">{tr("बैच आईडी", "Batch ID")}
          <input required className="plain-input" value={batchCode} maxLength={64} onChange={(event) => setBatchCode(event.target.value)} />
        </label>
        <label className="field">{tr("प्राप्त पैकेट", "Packets Received")}
          <input required className="plain-input" type="number" min="1" max="100000" step="1" value={packets}
            onChange={(event) => setPackets(event.target.value)} />
        </label>
        <label className="field">{tr("समाप्ति की तारीख", "Expiry Date")}
          <input required className="plain-input" type="date" min={asof} value={expiry} onChange={(event) => setExpiry(event.target.value)} />
        </label>
        <div className="thr-buttons">
          <button className="thr-button" disabled={busy}>{tr("प्राप्ति सहेजें", "Save receipt")}</button>
          <button className="thr-button thr-button--secondary" type="button" disabled={busy}
            onClick={declare}>{tr("स्टॉक की कमी दर्ज करें", "Declare stockout")}</button>
        </div>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}

export function AwwThrPanel({ children, detailsMap, asof, session, onRefresh, lactatingMothers }) {
  const { tr, pickName } = useLang();
  const [childId, setChildId] = useState("");
  const wardId = session.wardId;
  const ledger = useLiveQuery(() => db.thr_stock_ledger.where("ward_id").equals(wardId).toArray(), [wardId], []);
  const view = stockView(ledger, [], asof);
  const roster = children.filter(({ child }) => child.ward_id === wardId && !child.is_practice && child.status !== "MIGRATED_OUT");
  const selected = roster.find((row) => row.child.child_id === childId);
  const batch = view.active_batches[0];
  return (
    <section className="thr-card stack">
      <h2>{tr("घर ले जाने वाला राशन", "Take-Home Ration")}</h2>
      <div className="thr-buttons">
        <span className="thr-pill">
          {tr(`उपलब्ध स्टॉक · ${view.available_packets} पैकेट`, `Available stock · ${view.available_packets} packets`)}
          {batch && ` · ${tr("बैच", "Batch")} ${batch.batch_code}`}
        </span>
        {view.is_stockout && <span className="thr-pill thr-pill--sand">{tr("स्टॉक की कमी", "Stockout")}</span>}
      </div>
      <ReceiptDrawer {...{ wardId, asof, session, onRefresh }} />
      <label className="field">{tr("राशन वितरण के लिए बच्चा चुनें", "Select child for ration pickup")}
        <select className="plain-input" value={childId} onChange={(event) => setChildId(event.target.value)}>
          <option value="">{tr("बच्चा चुनें", "Select child")}</option>
          {roster.map(({ child }) => <option key={child.child_id} value={child.child_id}>{pickName(child)}</option>)}
        </select>
      </label>
      {selected && (
        <ThrPickupForm key={childId} child={selected.child} household={detailsMap[childId]?.household} {...{ asof, session, onRefresh }}
          doorstepEligible={selected.risk?.tier === "RED" || lactatingMothers.some((mother) => mother.linked_child_id === childId)} />
      )}
    </section>
  );
}

const reasons = {
  UNVERIFIED_PICKUP: ["असत्यापित वितरण", "Unverified pickup"],
  SILENT_DROPOFF: ["लगातार राशन छूटा", "Repeated missed pickups"],
  HIGH_RISK_SAM_MAM: ["पोषण संबंधी फॉलो-अप", "Nutrition follow-up"],
  RAPID_ENTRY_FLAG: ["तेज़ बैच प्रविष्टि", "Rapid entry flag"],
  RANDOM_20_PCT: ["20% का नमूना", "20% sample"],
};
const statuses = {
  [PENDING]: ["कॉल बाकी", "Pending call"],
  [CONFIRMED]: ["राशन मिला", "Confirmed"],
  [DISCREPANCY]: ["राशन नहीं मिला", "Discrepancy"],
  [RETRY]: ["पुनः कॉल", "Retry"],
};

async function fetchCallbacks(wardId, month, session, signal) {
  const token = await getAuthToken(session);
  const query = new URLSearchParams({ ward_id: wardId, cycle_month: month });
  const response = await fetch(apiUrl(`/api/v1/supervisor/thr-reconciliation?${query}`), {
    signal, headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error("Cannot load THR reconciliation");
  const data = await response.json();
  if (signal?.aborted) return;
  await db.transaction("rw", db.thr_callbacks, db.sync_queue, async () => {
    const [prior, queued] = await Promise.all([
      db.thr_callbacks.where("[ward_id+cycle_month]").equals([wardId, month]).toArray(),
      db.sync_queue.where("table").equals("thr_callbacks").and((row) => row.status === "PENDING").toArray(),
    ]);
    const ids = new Set(data.callbacks.map((row) => row.id));
    const pending = new Set(queued.map((row) => row.record_id));
    const byId = new Map(prior.map((row) => [row.id, row]));
    await db.thr_callbacks.bulkDelete(prior.filter((row) => !ids.has(row.id) && !pending.has(row.id)).map((row) => row.id));
    await db.thr_callbacks.bulkPut(data.callbacks.map((row) => resolveLastWriteWins(byId.get(row.id), row)));
  });
}

export function SupervisorThrPanel({ wardId, asof, session, readOnly, onRefresh }) {
  const { tr, pickName } = useLang();
  const [chosenMonth, setChosenMonth] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const month = (readOnly ? "" : chosenMonth) || asof.slice(0, 7);
  const day = month === asof.slice(0, 7) ? asof : `${month}-01`;
  const local = useLiveQuery(async () => {
    const [ledger, rations, children, cached, risks] = await Promise.all([
      db.thr_stock_ledger.where("ward_id").equals(wardId).toArray(),
      db.thr.where("ward_id").equals(wardId).toArray(),
      db.children.where("ward_id").equals(wardId).toArray(),
      db.thr_callbacks.where("[ward_id+cycle_month]").equals([wardId, month]).toArray(),
      db.risk.toArray(),
    ]);
    return { ledger, rations, children, cached: cached.filter((row) => !row.deleted_at), risks };
  }, [wardId, month]);

  useEffect(() => {
    if (readOnly || !session || !navigator.onLine) return;
    const controller = new AbortController();
    fetchCallbacks(wardId, month, session, controller.signal)
      .then(() => { if (!controller.signal.aborted) setUnavailable(false); })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [wardId, month, session, readOnly, refresh]);

  if (!local) return null;
  const { ledger, rations, children, cached, risks } = local;
  const view = stockView(ledger, rations, day);
  const callbacks = (cached.length ? cached : localSample({ wardId, month, day, children, rations, risks, existing: cached }))
    .slice().sort((a, b) => Object.keys(reasons).indexOf(a.selection_reason) - Object.keys(reasons).indexOf(b.selection_reason)
      || a.id.localeCompare(b.id));
  const flow = [
    [tr("प्राप्ति पर दर्ज SHG बैच", "SHG batches logged on receipt"), view.received_batches],
    [tr("केंद्र ने पैकेट प्राप्त किए", "AWC received packets"), view.received_packets],
    [tr("परिवार कोड से पुष्टि", "Family-code confirmed"), view.verified_family_packets],
    [tr("असत्यापित", "Unverified"), view.unverified_packets],
    [tr("बचा स्टॉक", "Remaining stock"), view.remaining_balance],
  ];
  const metrics = [
    [tr("शुरुआती स्टॉक", "Opening stock"), view.opening_packets],
    [tr("कुल वितरण", "AWW distributed"), view.distributed_packets],
    [tr("घर पर पुष्टि", "Doorstep confirmed"), view.verified_doorstep_packets],
    [tr("बैच से बिना मिलान का अंतर", "Unallocated stock variance"), view.stock_variance],
  ];
  async function resolve(callback, status) {
    setBusy(true);
    setMessage("");
    try {
      await saveCallback({ callback, status, session, day: indiaDate() });
      if (status === DISCREPANCY) setMessage(tr("जाँच का काम पूरे किए वादे में दर्ज हुआ।", "Investigation recorded in Promises Kept."));
      await onRefresh?.();
      setRefresh((value) => value + 1);
    } catch {
      setMessage(tr("नतीजा सहेजा नहीं जा सका। फिर कोशिश करें।", "Could not save the outcome. Try refreshing and resaving."));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <section className="thr-card stack">
      <div className="thr-header">
        <h3>{tr("राशन आपूर्ति और वितरण का हिसाब", "THR Supply & Distribution Ledger")}</h3>
        {!readOnly && <label className="field">{tr("राशन चक्र", "Ration cycle")}
          <input type="month" className="plain-input" value={month} max={asof.slice(0, 7)}
            onChange={(event) => setChosenMonth(event.target.value)} />
        </label>}
      </div>
      <ol className="thr-flow" aria-label={tr("राशन की आपूर्ति से वितरण तक", "Ration flow from supply to distribution")}>
        {flow.map(([label, value]) => <li key={label}><span>{label}</span><strong>{value}</strong></li>)}
      </ol>
      <dl className="thr-metrics">
        {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <div className="thr-buttons">
        {view.distributed_packets > view.received_packets && <span className="thr-pill thr-pill--crimson">
          {tr("इस चक्र में प्राप्ति से अधिक वितरण", "Distribution exceeds receipts this cycle")}
        </span>}
        {view.unverified_packets * 4 > view.distributed_packets && <span className="thr-pill thr-pill--sand">
          {tr("25% से अधिक वितरण असत्यापित", "Over 25% of pickups are unverified")}
        </span>}
      </div>
      {view.active_batches.length > 0 && <ul className="thr-batches">
        {view.active_batches.map((batch) => <li key={batch.batch_code}>
          <strong>{batch.batch_code}</strong> · {batch.remaining_packets} {tr("पैकेट", "packets")}
          {batch.expiry_date && ` · ${tr("समाप्ति", "Expires")} ${batch.expiry_date}`}
        </li>)}
      </ul>}
    </section>
    <section className="thr-card stack">
      <div className="thr-header">
        <h3>{tr("20% परिवारों की राशन पुष्टि कॉल", "20% Hindi IVRS & Supervisor Callback Queue")}</h3>
        {!readOnly && <button type="button" className="thr-button thr-button--secondary" onClick={async () => { await onRefresh?.(); setRefresh((v) => v + 1); }}>
          {tr("फिर से लोड करें", "Refresh")}
        </button>}
      </div>
      {(unavailable || !navigator.onLine) && <p className="muted">{tr("इस डिवाइस की कॉल सूची दिख रही है।", "Showing callbacks available on this device.")}</p>}
      {!callbacks.length && <p>{tr("इस वार्ड में कॉल के लिए परिवार उपलब्ध नहीं हैं।", "No households are available for this review.")}</p>}
      <div className="thr-callback-grid">
        {callbacks.map((callback) => {
          const child = children.find((row) => row.child_id === callback.child_id);
          const ration = rations.find((row) => row.child_id === callback.child_id && row.period === callback.cycle_month);
          const phone = child?.caregiver_phone || callback.caregiver_phone;
          const dialable = phone && /^\+?[\d ()-]{8,24}$/.test(phone);
          const [hi, en] = reasons[callback.selection_reason] || reasons.RANDOM_20_PCT;
          const canResolve = !readOnly && [PENDING, RETRY].includes(callback.status);
          return (
            <article className="thr-callback stack" key={callback.id}>
              <div className="thr-header">
                <strong>{pickName(child || callback) || callback.child_id}</strong>
                <span className={`thr-pill ${callback.status === DISCREPANCY ? "thr-pill--crimson" : callback.status === CONFIRMED ? "" : "thr-pill--sand"}`}>
                  {tr(...statuses[callback.status])}
                </span>
              </div>
              {dialable ? <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a>
                : <p className="muted">{tr("देखभालकर्ता का फ़ोन दर्ज नहीं है", "No caregiver phone on file")}</p>}
              <p>{tr(hi, en)}</p>
              <p className="muted">{modeLabel(ration?.verification_mode ?? callback.verification_mode, tr)}</p>
              {callback.resolved_at && <p className="muted">{callback.callback_channel === "HINDI_IVRS"
                ? tr("हिंदी IVRS का जवाब", "Hindi IVRS outcome")
                : tr("पर्यवेक्षक की कॉल", "Supervisor call outcome")}</p>}
              {canResolve && <div className="thr-buttons">
                {[CONFIRMED, DISCREPANCY, RETRY].map((status) => (
                  <button key={status} type="button" className={`thr-button ${status === CONFIRMED ? "" : "thr-button--secondary"}`}
                    disabled={busy} onClick={() => resolve(callback, status)}>
                    {tr(...statuses[status])}
                  </button>
                ))}
              </div>}
            </article>
          );
        })}
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  </>;
}
