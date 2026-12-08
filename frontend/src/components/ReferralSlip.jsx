import { activeReferralForContext, canPrepareChildReferral, referralContext, selectReferralFacility } from "../lib/referrals.js";
import { useState } from "react";
import { ArrowLeft, Check, Copy, MessageCircle, Printer } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { referralVoiceText } from "../lib/referralVoice.js";
import ReferralVoice from "./ReferralVoice.jsx";

export default function ReferralSlip({
  child,
  household,
  wardInfo,
  risk,
  referrals = [],
  facilities = [],
  readOnly = false,
  onBack,
  backLabel = null,
  onSaved,
}) {
  const { lang, tr, pickName } = useLang();
  const context = referralContext(risk);
  const existingRef = activeReferralForContext(referrals, context, facilities);
  const destination = facilities.find((item) => item.facility_id === existingRef?.facility_id)
    || selectReferralFacility(facilities, child.ward_id, context.type);
  const title = tr(context.title_hi, context.title_en);
  const reason = tr(context.reason_hi, context.reason_en);
  const step = tr(context.step_hi, context.step_en);
  const destinationName = pickName(destination) || (context.type === "NRC" ? "NRC" : "ANM / PHC");
  const canSave = !readOnly && canPrepareChildReferral(child) && Boolean(existingRef || destination);

  const [status, setStatus] = useState(existingRef?.status || "GENERATED");
  const [copied, setCopied] = useState(false);
  const [saveError, setSaveError] = useState(false);

  const today = new Date().toLocaleDateString(lang === "en" ? "en-IN" : "hi-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const latest = risk.latestMeas;
  const childName = pickName(child);
  const wardName = pickName(wardInfo) || child.ward_id;

  const summaryText = tr(
    [
      `नन्हा कदम — ${title}`,
      `बच्चा: ${childName} (${risk.ageMonths} माह, ${child.sex === "F" ? "बालिका" : "बालक"})`,
      `केंद्र: ${wardName}`,
      latest
        ? `माप: वजन ${latest.weight_kg} किग्रा, लंबाई ${latest.len_ht_cm} सेमी${latest.muac_cm != null ? `, MUAC ${latest.muac_cm} सेमी` : ""}`
        : "",
      `रेफरल केंद्र: ${destinationName}`,
      `कारण: ${reason}`,
      step,
    ],
    [
      `Nanha Kadam — ${title}`,
      `Child: ${childName} (${risk.ageMonths} mo, ${child.sex === "F" ? "Girl" : "Boy"})`,
      `Centre: ${wardName}`,
      latest
        ? `Measurements: Weight ${latest.weight_kg} kg, Length/Ht ${latest.len_ht_cm} cm${latest.muac_cm != null ? `, MUAC ${latest.muac_cm} cm` : ""}`
        : "",
      `Destination: ${destinationName}`,
      `Reason: ${reason}`,
      step,
    ],
  )
    .filter(Boolean)
    .join("\n");

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(summaryText)}`;
  const voiceText = referralVoiceText({ child, ward: wardInfo, facility: destination, context });

  async function saveReferralStatus(nextStatus) {
    if (!canSave) return;
    setSaveError(false);
    try {
      const savedStatus = await db.transaction("rw", db.referrals, db.sync_queue, async () => {
        const saved = await db.referrals.where("child_id").equals(child.child_id).filter((ref) => !ref.deleted_at).sortBy("created");
        const current = activeReferralForContext(saved, context, facilities);
        if (current && (nextStatus === "GENERATED" || current.status !== "GENERATED")) return current.status;

        const nowIso = new Date().toISOString();
        const meta = buildSyncMeta({
          updated_at: nowIso,
          version: (current?.version ?? 0) + 1,
          client_uuid: current?.client_uuid,
        });
        const refRow = {
          ref_id: current?.ref_id || createId(ID_PREFIXES.referrals),
          child_id: child.child_id,
          ward_id: child.ward_id,
          facility_id: current ? current.facility_id : destination.facility_id,
          created: current?.created || nowIso,
          criteria: current?.criteria || context.criteria,
          status: nextStatus,
          admitted_on: current?.admitted_on || null,
          discharged_on: current?.discharged_on || null,
          ...meta,
        };
        await db.referrals.put(refRow);
        await db.sync_queue.put({
          queue_id: createId(ID_PREFIXES.sync_queue),
          table: "referrals",
          record_id: refRow.ref_id,
          operation: "UPSERT",
          status: "PENDING",
          created_at: nowIso,
          payload: { ...refRow, sent_confirmed: nextStatus === "SENT" },
          ...meta,
        });
        return nextStatus;
      });
      setStatus(savedStatus);
      if (onSaved) await onSaved();
    } catch {
      setSaveError(true);
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored if unavailable
    }
  }

  async function handlePrint() {
    if (canSave) await saveReferralStatus("GENERATED");
    window.print();
  }

  return (
    <section className="stack" style={{ paddingBottom: "88px" }} aria-labelledby="referral-title">
      <div className="no-print">
        <button
          type="button"
          className="secondary-btn"
          onClick={onBack}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{backLabel || tr("वापस", "Back")}</span>
        </button>
      </div>

      <article className="hero-card print-slip">
        <div className="row-between">
          <div>
            <p className="muted">
              {tr("नन्हा कदम", "Nanha Kadam")} · {destinationName}
            </p>
            <h1 id="referral-title" className="page-title">
              {title}
            </h1>
          </div>
          <span className={`tier-pill tier-${context.tier}`}>{status}</span>
        </div>

        <p className="muted">{tr("दिनांक:", "Date:")} {today} · {wardName}</p>

        <div className="timeline-list">
          <div className="timeline-row">
            <strong>{tr("बच्चे का नाम:", "Child Name:")}</strong> {childName} ({risk.ageMonths} {tr("माह", "mo")},{" "}
            {child.sex === "F" ? tr("बालिका", "Girl") : tr("बालक", "Boy")})
          </div>
          <div className="timeline-row">
            <strong>{tr("परिवार:", "Household:")}</strong>{" "}
            {lang === "en"
              ? household?.head_name || household?.head_name_hi || "—"
              : household?.head_name_hi || household?.head_name || "—"}
          </div>
          {latest && (
            <div className="timeline-row">
              <strong>{tr("नवीनतम माप:", "Latest Measurement:")}</strong> {tr("वजन", "Weight")} {latest.weight_kg} {tr("किग्रा", "kg")} · {tr("लंबाई", "Len/Ht")} {latest.len_ht_cm} {tr("सेमी", "cm")}
              {latest.muac_cm != null ? ` · MUAC ${latest.muac_cm} ${tr("सेमी", "cm")}` : ""}
              {latest.oedema ? tr(" · पैरों में सूजन", " · Bilateral oedema") : ""}
            </div>
          )}
          <div className="timeline-row">
            <strong>{tr("रेफरल कारण:", "Referral Reason:")}</strong> {reason}
          </div>
          <div className="timeline-row">
            <strong>{tr("सुझाया गया कदम:", "Recommended Action:")}</strong>{" "}
            {step}
          </div>
        </div>

        <p className="muted" style={{ marginTop: "6px" }}>
          {tr(
            "नोट: यह पर्ची आंगनवाड़ी कार्यकर्ता के सहयोग के लिए है; अंतिम चिकित्सकीय निर्णय स्वास्थ्य अधिकारी का होगा।",
            "Note: This slip supports the Anganwadi worker; clinical decisions rest with the receiving health team.",
          )}
        </p>
      </article>

      <div className="stack no-print">
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="primary-btn"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            textDecoration: "none",
          }}
        >
          <MessageCircle size={18} aria-hidden="true" />
          <span>{tr("WhatsApp से भेजें (आशा / परिवार)", "Share via WhatsApp (ASHA / Family)")}</span>
        </a>

        <ReferralVoice key={`${child.child_id}:${voiceText}`} text={voiceText} />

        {canSave && status === "GENERATED" && (
          <button type="button" className="secondary-btn" onClick={() => saveReferralStatus("SENT")}>
            {tr("भेजने की पुष्टि करें", "Confirm referral was sent")}
          </button>
        )}
        {!readOnly && !canSave && <p role="status">{tr("रेफरल केंद्र उपलब्ध होने पर रिकॉर्ड सहेजा जा सकेगा।", "Select an available referral facility before saving.")}</p>}
        {saveError && <p role="alert">{tr("रेफरल सहेजा नहीं जा सका।", "Could not save the referral.")}</p>}

        <div className="row-between">
          <button
            type="button"
            className="secondary-btn"
            onClick={handlePrint}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
          >
            <Printer size={18} aria-hidden="true" />
            <span>{tr("प्रिंट / PDF", "Print / PDF")}</span>
          </button>

          <button
            type="button"
            className="secondary-btn"
            onClick={handleCopy}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
          >
            {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
            <span>{copied ? tr("कॉपी हो गया", "Copied") : tr("संदेश कॉपी करें", "Copy Message")}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
