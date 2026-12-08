import { useEffect, useId, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { MapPin, Printer } from "lucide-react";
import { db } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import { auditDay, auditRate, auditTone, auditTrend, buildWardAudit } from "../lib/wardAudit.js";
import { auditAlert, auditBreakdown, auditFigure, auditLabels, auditPercent, fieldBreakdown } from "./wardAuditLabels.jsx";
import WardAuditDrawer from "./WardAuditDrawer.jsx";
import "./wardAudit.css";

const lenses = {
  ALL: ["सभी संकेतक", "All Metrics"],
  CLINICAL: ["बच्चों का पोषण", "Child Nutrition"],
  FIELD: ["कार्य एवं लोकेशन जाँच", "Field & GPS Audit"],
};
const ages = {
  ALL: ["सभी बच्चे (0–6 वर्ष)", "All Children (0–6y)"],
  HOME: ["गृह भेंट (0–3 वर्ष)", "Home Visits (0–3y)"],
  CENTRE: ["केंद्र (3–6 वर्ष)", "Centre (3–6y)"],
};
const clinical = ["urgent", "watch", "health"];
const field = ["coverage", "field"];
const columns = { ALL: [...clinical, ...field], CLINICAL: clinical, FIELD: field };
const mapOptions = ["burden", "coverage", "gps", "stockout"];
const EMPTY = {};
const trends = {
  up: ["↑", "30 दिन में बढ़ा", "Up from the prior 30 days"],
  down: ["↓", "30 दिन में घटा", "Down from the prior 30 days"],
  flat: ["→", "30 दिन में स्थिर", "Steady versus the prior 30 days"],
};

function AuditCell({ indicator, row, open, wardName }) {
  const { tr } = useLang();
  const tooltipId = useId();
  const cell = row.cells[indicator];
  const rate = auditRate(cell);
  const summary = rate == null ? "—" : auditPercent.format(rate);
  const tone = auditTone(indicator, cell);
  const alert = tone !== "optimal" && auditAlert(cell, tr);
  const breakdown = auditBreakdown(cell, tr);
  if (indicator === "field") {
    breakdown.unshift(...fieldBreakdown(row.cells, tr));
  }
  const [arrow, hi, en] = trends[auditTrend(cell, row.prior[indicator])] || ["·", "तुलना के लिए डेटा नहीं", "No comparable history"];
  return <div className="ward-audit-slot">
    <button type="button" className="ward-audit-cell rounded-xl p-3 text-center" data-tone={tone}
      aria-label={`${wardName}, ${tr(...auditLabels[indicator])}, ${auditFigure(cell)}`} aria-describedby={tooltipId}
      onClick={() => open(row, indicator)}>
      <span className="ward-audit-mobile-label">{tr(...auditLabels[indicator])}</span>
      <strong className="ward-audit-figure">{summary} <span aria-hidden="true">{arrow}</span></strong>
      <span className="ward-audit-count">{cell.denominator ? `${cell.n} / ${cell.denominator}` : tr("डेटा नहीं", "No data")}
        {alert && <span className="ward-audit-alert">{alert}</span>}</span>
    </button>
    <div id={tooltipId} role="tooltip" className="ward-audit-tooltip no-print">
      <strong>{tr(...auditLabels[indicator])} · {auditFigure(cell)}</strong><span>{tr(hi, en)}</span>
      {breakdown.map((line) => <span key={line}>{line}</span>)}
    </div>
  </div>;
}

function SyncPill({ date, now }) {
  const { tr } = useLang();
  const minutes = Math.max(0, Math.floor((now - Date.parse(date)) / 60000));
  if (!date || !Number.isFinite(minutes)) return <span className="ward-audit-sync" data-sync="unknown">{tr("सिंक दर्ज नहीं है", "No sync recorded")}</span>;
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  return <span className="ward-audit-sync" data-sync={hours >= 48 ? "lagging" : "recent"} title={new Date(date).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}>
    {days ? tr(`${days} दिन पहले सिंक`, `Synced ${days}d ago`) : hours
      ? tr(`${hours} घंटे पहले सिंक`, `Synced ${hours}h ago`) : tr(`${minutes} मिनट पहले सिंक`, `Synced ${minutes}m ago`)}
  </span>;
}

async function readLocalAudit(userId) {
  const [locationUpdates, checks, sessions, followupEvents, supplyReports, audits, conflicts, source, sync] = await Promise.all([
    db.household_location_updates.toArray(), db.vhsnd_weight_checks.toArray(), db.vhsnd_session.toArray(),
    db.visit_followup_events.toArray(), db.supply_reports.toArray(), db.measurement_audit.toArray(),
    db.sync_queue.where("status").equals("CONFLICT").toArray(), db.meta.get(`ward_audit_${userId}`), db.meta.get("last_sync_at"),

  ]);
  const conflicted = new Set(conflicts.map((row) => row.record_id));
  const bySession = new Map(sessions.filter((row) => !row.deleted_at).map((row) => [row.session_id, row]));
  return {
    source: source?.value || EMPTY, sync: sync?.value, locationUpdates,
    weightChecks: checks.filter((row) => !row.deleted_at && bySession.has(row.session_id))
      .map((check) => ({ check, session: bySession.get(check.session_id) })),
    followupEvents: followupEvents.filter((row) => !conflicted.has(row.event_id)),
    supplyReports: supplyReports.filter((row) => !conflicted.has(row.report_id)),
    acceptedMeasurements: audits.filter((row) => row.accepted === true),
    rejectedMeasurements: audits.filter((row) => row.accepted === false),
  };
}

export default function WardAudit({ wards, users, details, asof, session, readOnly, thrStock, facilities, onSelectChild, onRefresh }) {
  const { tr, pickName } = useLang();
  const [lens, setLens] = useState("ALL");
  const [ageGroup, setAgeGroup] = useState("ALL");
  const [view, setView] = useState("matrix");
  const [mapIndicator, setMapIndicator] = useState("burden");
  const [selection, setSelection] = useState(null);
  const [now, setNow] = useState(Date.now);

  const local = useLiveQuery(() => readLocalAudit(session?.userId), [session?.userId], EMPTY);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(interval);
  }, []);

  const latestDemoDay = useMemo(() => {
    if (!session?.demoMode || readOnly) return "";
    let latest = "";
    for (const detail of Object.values(details)) {
      for (const row of detail.measurements || []) {
        if (!row.deleted_at && !row.is_practice && auditDay(row.date) <= asof && auditDay(row.date) > latest) {
          latest = auditDay(row.date);
        }
      }
    }
    return latest;
  }, [asof, details, readOnly, session?.demoMode]);
  const demoPeriod = latestDemoDay && Date.parse(asof) - Date.parse(latestDemoDay) >= 30 * 86400000;
  const auditDate = demoPeriod ? latestDemoDay : asof;
  useEffect(() => {
    if (readOnly || !navigator.onLine || !session?.userId) return;
    const request = new AbortController();
    async function refreshAudit() {
      try {
        const token = await getAuthToken(session);
        if (!token || request.signal.aborted) return;
        const response = await fetch(apiUrl(`/api/v1/supervisor/ward-audit?asof=${auditDate}`), {
          headers: { Authorization: `Bearer ${token}` }, signal: request.signal,
        });
        if (!response.ok) return;
        const source = await response.json();
        if (!request.signal.aborted) await db.meta.put({ key: `ward_audit_${session.userId}`, value: source });
      } catch {
        // Use the cached audit records when the API is unreachable.
      }
    }
    void refreshAudit();
    return () => request.abort();
  }, [auditDate, local.sync, readOnly, session]);
  const source = readOnly ? EMPTY : local.source || EMPTY;
  const audit = useMemo(() => buildWardAudit({
    wards, users, details, ageGroup, asof: auditDate, hasCurrentRisk: !demoPeriod, readOnly, facilities, ...local,
    dqEvents: source.dq_events,
    thrStock: [...new Map([...(thrStock || []), ...(source.thr_stock || [])].map((row) => [`${row.ward_id}:${row.month}`, row])).values()],
    visitDistances: source.visit_distances, lastSync: source.last_sync_at,
    acceptedMeasurements: [...(local.acceptedMeasurements || []), ...(source.accepted_measurements || [])],
    rejectedMeasurements: [...(local.rejectedMeasurements || []), ...(source.rejected_measurements || [])],
  }), [wards, users, details, ageGroup, auditDate, demoPeriod, readOnly, thrStock, facilities, local, source]);
  const names = columns[lens];
  const villageName = tr("पूरा गाँव", "Whole Village");
  const rows = [audit.village, ...audit.rows];
  const active = selection && rows.find((row) => (row.ward?.ward_id || "village") === selection.wardId);
  const open = (row, indicator) => setSelection({ wardId: row.ward?.ward_id || "village", indicator });

  return <section className="ward-audit w-full" aria-labelledby="ward-audit-title">
    <div className="ward-audit-top">
      <div><h2 id="ward-audit-title">{tr("वार्ड स्वास्थ्य एवं कार्य हीटमैप", "Ward Health & Field Heatmap")}</h2>
        <p>{session?.demoMode && <span className="ward-audit-sample">{tr("मौजूदा डेमो रिकॉर्ड", "Existing demo records")}</span>}
          <time dateTime={auditDate}>{auditDate}</time></p></div>
      <button type="button" className="ward-audit-print no-print" onClick={() => window.print()}>
        <Printer size={17} aria-hidden="true" /> {tr("रिपोर्ट प्रिंट करें", "Print Report")}
      </button>
    </div>
    <div className="ward-audit-filters no-print">
      <div className="ward-audit-lenses" role="group" aria-label={tr("संकेतक समूह", "Focus lens")}>
        {Object.entries(lenses).map(([key, text]) => <button type="button" key={key} aria-pressed={lens === key}
          onClick={() => setLens(key)}>{tr(...text)}</button>)}
      </div>
      <div className="ward-audit-choices">
        <label>{tr("आयु समूह", "Age group")}
          <select value={ageGroup} onChange={(event) => setAgeGroup(event.target.value)}>
            {Object.entries(ages).map(([key, text]) => <option key={key} value={key}>{tr(...text)}</option>)}
          </select>
        </label>
        <div className="ward-audit-view" role="group" aria-label={tr("दृश्य", "View")}>
          <button type="button" aria-pressed={view === "matrix"} onClick={() => setView("matrix")}>{tr("हीटमैप", "Heatmap Grid")}</button>
          <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>{tr("गाँव का नक्शा", "Village Map")}</button>
        </div>
      </div>
      {audit.modelWard && <button type="button" className="ward-audit-model" onClick={() => open(audit.modelWard, "postSam")}>
        <strong>{tr("आदर्श वार्ड", "Model Ward")} · {pickName(audit.modelWard.ward)}</strong>
        <span>{auditPercent.format(auditRate(audit.modelWard.cells.coverage))} {tr("वजन कवरेज", "weighed")}
          {" · "}{audit.modelWard.cells.postSam.n} {tr("बच्चों में सुधार", "post-SAM recoveries")}</span>
      </button>}
    </div>
    <p className="ward-audit-print-age">{tr(...ages[ageGroup])}</p>
    <div className="ward-audit-legend" aria-label={tr("रंग संकेत", "Colour key")}>
      <span data-tone="optimal">{tr("संतोषजनक", "Optimal")}</span><span data-tone="low">{tr("कम", "Low")}</span>
      <span data-tone="elevated">{tr("समीक्षा", "Review")}</span><span data-tone="priority">{tr("प्राथमिकता", "Priority")}</span>
    </div>
    <div className={`ward-audit-grid${view === "map" ? " ward-audit-matrix-hidden" : ""}`}>
      <table className="ward-audit-table w-full">
        <colgroup><col className="ward-audit-ward-column" />{names.map((key) => <col key={key} />)}</colgroup>
        <thead>
          <tr><th scope="col" className="ward-audit-identity">{tr("वार्ड और कार्यकर्ता", "Ward & AWW")}</th>
            {names.map((key) => <th key={key} scope="col">{tr(...auditLabels[key])}</th>)}</tr>
        </thead>
        <tbody>{rows.map((row) => {
          const wardName = row.ward ? pickName(row.ward) : villageName;
          return <tr key={row.ward?.ward_id || "village"} className={row.ward ? "" : "ward-audit-total"}>
            <th scope="row" className="ward-audit-identity">
              <strong>{wardName}</strong>
              {row.ward ? <><small>{row.ward.awc_code || "—"} · {pickName(row.worker) || "—"}</small>
                {!readOnly && <SyncPill date={row.lastSync} now={now} />}</>
                : <small>{tr(`${audit.rows.length} वार्ड`, `${audit.rows.length} Wards`)}</small>}
            </th>
            {names.map((key) => <td key={key}><AuditCell indicator={key} row={row} open={open} wardName={wardName} /></td>)}
          </tr>;
        })}</tbody>
      </table>
    </div>
    {view === "map" && <div className="ward-audit-map-view no-print">
      <div className="ward-audit-map-heading">
        <p>{tr("सांकेतिक नक्शा · वास्तविक सीमाएँ नहीं", "Schematic map · boundaries are illustrative")}</p>
        <label>{tr("नक्शे का संकेतक", "Map indicator")} <select value={mapIndicator} onChange={(event) => setMapIndicator(event.target.value)}>
          {mapOptions.map((key) => <option value={key} key={key}>{tr(...auditLabels[key])}</option>)}
        </select></label>
      </div>
      <div className="ward-audit-map w-full min-h-[440px]">
        {audit.rows.map((row) => <button key={row.ward.ward_id} type="button" data-tone={auditTone(mapIndicator, row.cells[mapIndicator])}
          onClick={() => open(row, mapIndicator)}>
          <strong>{pickName(row.ward)}</strong>
          <strong className="text-lg">{auditFigure(row.cells[mapIndicator])}</strong>
          <span><MapPin size={16} aria-hidden="true" /> {row.ward.awc_code} · {pickName(row.worker)}</span>
        </button>)}
      </div>
    </div>}
    {active && <WardAuditDrawer key={`${selection.wardId}:${selection.indicator}`} row={active} indicator={selection.indicator}
      {...{ asof, auditDate, session, readOnly, onSelectChild, onRefresh }} wardRows={audit.rows} onClose={() => setSelection(null)} />}
  </section>;
}
