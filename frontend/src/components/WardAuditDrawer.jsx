import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { buildSyncMeta, db } from "../db/dexie.js";
import { saveFollowupEvent } from "../lib/fieldAssist.js";
import { useLang } from "../lib/i18n.js";
import { shiftAuditDay } from "../lib/wardAudit.js";
import { auditLabels, auditFigure, AuditSubstates, fieldBreakdown } from "./wardAuditLabels.jsx";

function RecordDetails({ item }) {
  const { tr, lang } = useLang();
  if (item.type === "visit") return <p>{item.date} · {item.isVerified ? tr("घर के पास सत्यापित", "Verified near home")
    : item.outOfRange ? tr("घर की सीमा से बाहर", "Outside the home radius") : tr("लोकेशन की पुष्टि नहीं", "Location unverified")}
    {item.distance != null ? ` · ${Math.round(item.distance)} m` : item.bucket && item.bucket !== "UNVERIFIED" ? ` · ${item.bucket}` : ""}
    {item.child.household_id && ` · ${item.child.household_id}`}</p>;
  if (item.type === "pin") return <p>{item.date} · {({
    FIRST_FIX: tr("पहली लोकेशन दर्ज", "First pin recorded"), INACCURATE: tr("गलत पिन सुधारा", "Incorrect pin corrected"),
    MOVED: tr("परिवार का पता बदला", "Family moved"), USER_CORRECTION: tr("पिन सुधारा", "Pin corrected"),
  })[item.code] || tr("घर का पिन बदला", "Household pin updated")}</p>;
  if (item.type === "reading") return <p>{item.date} · {tr("जाँच के लिए चिह्नित", "Flagged for review")} · {item.weight} kg / {item.height} cm
    {item.previous && ` · ${tr("पिछला साफ़ माप", "Previous accepted reading")} ${item.previous.weight_kg} kg / ${item.previous.len_ht_cm} cm (${item.previous.date})`}</p>;
  if (item.type === "scale") return <p>{item.date} · {tr("बैच में तराज़ू जाँच", "Batch scale check")} · {item.count}/{item.total} {tr("मापों में बदलाव", "readings shifted")}</p>;
  if (item.type === "quality") return <p>{item.date} · {tr("डाटा गुणवत्ता जाँच", "Ward data quality audit")}</p>;
  if (["stock", "supply", "ration"].includes(item.type)) return <p>{item.date} · {item.escalated
    ? tr("आपूर्ति की समस्या आगे भेजी गई", "Supply escalation recorded") : tr("आपूर्ति में कमी दर्ज", "Stockout recorded")}
    {!!item.count && ` · ${item.count} ${tr("दिन", "days")}`}</p>;
  if (item.type === "weighing") return <p>{item.covered ? `${item.date} · ${item.weight} kg` : tr("इस चक्र में मान्य वजन दर्ज नहीं", "No verified weighing this cycle")}</p>;
  if (item.type === "postSam") return <p>{tr("बाद की जाँच में सुधार दर्ज", "Recovery confirmed at follow-up")}
    {" · "}{item.date || item.lastDate}
    {item.discharge && ` · ${tr("NRC से छुट्टी", "NRC discharge")} ${item.discharge}`}</p>;
  if (item.type === "followup") return <p>{item.task || tr("दर्ज देखभाल का काम", "Recorded care task")} · {tr("नियत", "Due")} {item.due}
    {" · "}{item.closed ? (item.onSchedule ? tr("समय पर पूरा", "Closed on time") : tr("देर से पूरा", "Closed late")) : tr("खुला", "Open")}
    {item.stockout && ` · ${tr("राशन की कमी", "Stockout")}`}</p>;
  return <>
    <p>{item.risk.trigger === "EARLY_DRIFT" ? tr("वृद्धि में शुरुआती गिरावट का संकेत।", "Early sign of declining growth.")
      : (lang === "hi" ? item.risk.reasonHi : item.risk.reasonEn) || tr("दर्ज माप और सेवाएँ देखें", "Review recorded measurements and services")}</p>
    <p className="muted">{tr("आखिरी माप", "Last measurement")} {item.lastDate || "—"}</p>
    {!!item.referrals?.length && <p>{item.referrals.length} {tr("पोषण केंद्र रेफरल खुले", "NRC referrals open")}</p>}
    {!!item.vaccines?.length && <p>{tr("बकाया टीके", "Overdue vaccines")}: {item.vaccines.map((r) => r.dose_name || r.vaccine).join(", ")}</p>}
    {!!item.illnesses?.length && <p>{tr("हाल के लक्षण", "Recent symptoms")}: {item.illnesses.map((r) =>
      `${/FEVER/i.test(r.type) ? tr("बुखार", "Fever") : tr("दस्त", "Diarrhoea")} (${r.start})`).join(", ")}</p>}
    {item.stockout && <p>{tr("राशन की कमी दर्ज", "Supply gap recorded")}</p>}
    {item.recoveryHold && <p>{tr("गंभीर कुपोषण के बाद निगरानी", "On post-SAM recovery hold")}</p>}
    {!!item.familyMisses && <p>{item.familyMisses} {tr("राशन नहीं लिया", "missed pickups")}</p>}
  </>;
}

async function escalateSupply(wardId, asof, userId) {
  const month = asof.slice(0, 7);
  const reportId = `sup_audit_${wardId}_${month}`;
  await db.transaction("rw", db.supply_reports, db.sync_queue, async () => {
    const previous = await db.supply_reports.get(reportId);
    if (previous) {
      const queue = await db.sync_queue.where("record_id").equals(reportId).first();
      if (queue?.status !== "CONFLICT") return;
      await db.sync_queue.delete(queue.queue_id);
    }
    const meta = buildSyncMeta();
    const report = { report_id: reportId, ward_id: wardId, month, kind: "STOCKOUT", status: "ESCALATED",
      note: "Supervisor escalated a recorded ward stockout.", reported_by: userId, reported_at: meta.updated_at, ...meta };
    await db.supply_reports.put(report);
    await db.sync_queue.add({ queue_id: meta.client_uuid, record_id: reportId, table: "supply_reports",
      operation: "UPSERT", payload: report, status: "PENDING", created_at: meta.updated_at, ...meta });
  });
}

export default function WardAuditDrawer({ row, indicator, asof, auditDate, session, readOnly, onClose, onSelectChild, onRefresh, wardRows }) {
  const { tr, pickName } = useLang();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  const cell = row.cells[indicator];
  const actionable = session?.scope === "MUKHYA_SEVIKA" && !readOnly;
  const task = `वार्ड समीक्षा: ${auditLabels[indicator][0]}`;
  const supplyWards = (row.ward ? [row] : wardRows).filter((r) => r.cells.stockout.n > 0 || r.cells.stockout.items.length > 0);
  async function save(work) {
    setBusy(true);
    setFeedback("");
    try {
      await work();
      setFeedback(tr("बदलाव सहेजा गया।", "Change saved."));
      await onRefresh?.();
    } catch (error) {
      setFeedback(error?.message === "ASSIGNED_ALREADY" ? tr("यह काम पहले से खुला है।", "This task is already open.")
        : tr("बदलाव सहेज नहीं पाए। फिर कोशिश करें।", "Could not save the change. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="ward-audit-drawer max-w-lg no-print" aria-labelledby="ward-audit-detail"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header>
      <div><h3 id="ward-audit-detail">{tr(...auditLabels[indicator])}</h3>
        <p>{row.ward ? pickName(row.ward) : tr("पूरा गाँव", "Whole Village")}
          {row.worker && ` · ${pickName(row.worker)}`}</p>
        <strong>{auditFigure(cell)}</strong>
      </div>
      <button type="button" onClick={onClose} aria-label={tr("बंद करें", "Close audit")} autoFocus><X size={22} /></button>
    </header>
    <AuditSubstates cell={cell} />
    {indicator === "field" && <div>{fieldBreakdown(row.cells, tr).map((line) => <p key={line}>{line}</p>)}</div>}
    {feedback && <p role="status">{feedback}</p>}
    {actionable && ["stockout", "watch", "field", "closure"].includes(indicator) && supplyWards.map((r) => {
      const done = r.cells.stockout.items.some((item) => item.escalated);
      return <button key={r.ward.ward_id} type="button" className="secondary-btn" disabled={busy || done}
        onClick={() => save(() => escalateSupply(r.ward.ward_id, auditDate, session.userId))}>
        {done ? tr("आपूर्ति एस्केलेशन दर्ज", "Supply escalation recorded") : tr("आपूर्ति की समस्या आगे भेजें", "Escalate Supply")} · {pickName(r.ward)}
      </button>;
    })}
    <div className="ward-audit-records">
      {!cell.items.length && <p>{tr("इस समय सीमा में कोई संबंधित रिकॉर्ड नहीं।", "No matching records in this period.")}</p>}
      {cell.items.map((item, index) => <article key={`${item.type}:${item.id}:${index}`}>
        <div className="ward-audit-record-heading">
          <strong>{pickName(item.child) || item.householdId || tr("वार्ड रिकॉर्ड", "Ward record")}</strong>
          {item.child && <span className={`tier-pill tier-${item.risk.tier}`}>
            {({ RED: tr("तत्काल", "Urgent"), YELLOW: tr("नज़र रखें", "Watch"), GREEN: tr("ठीक", "Healthy") })[item.risk.tier] || tr("अभी जाँच नहीं", "Unassessed")}
          </span>}
        </div>
        {item.child && <small>{item.age} {tr("माह", "months")} · {item.child.child_id}
          {!row.ward && ` · ${pickName(wardRows.find((r) => r.ward.ward_id === item.child.ward_id)?.ward)}`}</small>}
        <RecordDetails item={item} />
        {item.child && <div className="ward-audit-record-actions">
          {actionable && !item.closed && item.covered !== true && item.type !== "postSam" && <button type="button" className="secondary-btn" disabled={busy || item.reminded}
            onClick={() => save(() => saveFollowupEvent(item.assigned ? {
              child: item.child, followupId: item.followupId, stage: "REMINDED", session,
              note: tr("कृपया तय फॉलो-अप की स्थिति जाँचें।", "Please review the assigned follow-up."),
            } : { child: item.child, followupId: item.followupId,
              stage: "ASSIGNED", session, note: tr("मुख्य सेविका ने वार्ड समीक्षा में सत्यापित किया।", "Approved by the supervisor during ward review."),
              task: item.task || task, due: item.due > asof ? item.due : shiftAuditDay(asof, indicator === "urgent" ? 0 : 7), owner: "AWW" }))}>
            {item.reminded ? tr("अनुस्मारक दर्ज", "Reminder recorded") : tr("कार्यकर्ता को याद दिलाएँ", "Remind AWW")}
          </button>}
          <button type="button" className="text-link-btn" onClick={() => { onClose(); onSelectChild?.(item.child.child_id); }}>
            {tr("बच्चे की समयरेखा देखें", "View Child Timeline")}
          </button>
        </div>}
      </article>)}
    </div>
  </dialog>;
}
