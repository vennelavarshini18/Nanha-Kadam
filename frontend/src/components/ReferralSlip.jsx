import { useState } from "react";
import { ArrowLeft, Check, Copy, MessageCircle, Printer } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";

export default function ReferralSlip({
  child,
  household,
  wardInfo,
  risk,
  referrals = [],
  onBack,
  onSaved,
}) {
  const existingRef =
    [...referrals]
      .sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")))[0] || null;

  const [status, setStatus] = useState(existingRef?.status || "GENERATED");
  const [copied, setCopied] = useState(false);

  const today = new Date().toLocaleDateString("hi-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const latest = risk.latestMeas;
  const childName = child.name_hi || child.name;
  const wardName = wardInfo?.name_hi || child.ward_id;

  const summaryText = [
    "नन्हा कदम — NRC रेफरल पर्ची",
    `बच्चा: ${childName} (${risk.ageMonths} माह, ${child.sex === "F" ? "बालिका" : "बालक"})`,
    `केंद्र: ${wardName}`,
    latest
      ? `माप: वजन ${latest.weight_kg} किग्रा, लंबाई ${latest.len_ht_cm} सेमी${latest.muac_cm != null ? `, MUAC ${latest.muac_cm} सेमी` : ""}`
      : "",
    `कारण: ${risk.reasonHi}`,
    `कदम: ${risk.action.action_title_hi}`,
    "कृपया परिवार व आशा दीदी के साथ नजदीकी NRC केंद्र भेजें।",
  ]
    .filter(Boolean)
    .join("\n");

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(summaryText)}`;

  async function saveReferralStatus(nextStatus) {
    const nowIso = new Date().toISOString();
    const meta = buildSyncMeta({
      updated_at: nowIso,
      version: (existingRef?.version ?? 0) + 1,
      client_uuid: existingRef?.client_uuid,
    });

    const refRow = {
      ref_id: existingRef?.ref_id || createId(ID_PREFIXES.referrals),
      child_id: child.child_id,
      ward_id: child.ward_id,
      facility_id: existingRef?.facility_id || "fac_nrc_01",
      created: existingRef?.created || nowIso,
      criteria: existingRef?.criteria || risk.trigger || "SAM_REFERRAL",
      status: nextStatus,
      admitted_on: existingRef?.admitted_on || null,
      discharged_on: existingRef?.discharged_on || null,
      ...meta,
    };

    const syncRow = {
      queue_id: createId(ID_PREFIXES.sync_queue),
      table: "referrals",
      record_id: refRow.ref_id,
      operation: "UPSERT",
      status: "PENDING",
      created_at: nowIso,
      payload: refRow,
      ...meta,
    };

    await db.transaction("rw", db.referrals, db.sync_queue, async () => {
      await db.referrals.put(refRow);
      await db.sync_queue.put(syncRow);
    });
    setStatus(nextStatus);
    if (onSaved) await onSaved();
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

  function handlePrint() {
    saveReferralStatus(status === "GENERATED" ? "GENERATED" : status).catch(() => {});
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
          <span>वापस</span>
        </button>
      </div>

      <article className="hero-card print-slip">
        <div className="row-between">
          <div>
            <p className="muted">नन्हा कदम · पोषण पुनर्वास केंद्र (NRC) रेफरल</p>
            <h1 id="referral-title" className="page-title">
              NRC रेफरल पर्ची
            </h1>
          </div>
          <span className="tier-pill tier-RED">{status}</span>
        </div>

        <p className="muted">दिनांक: {today} · {wardName}</p>

        <div className="timeline-list">
          <div className="timeline-row">
            <strong>बच्चे का नाम:</strong> {childName} ({risk.ageMonths} माह,{" "}
            {child.sex === "F" ? "बालिका" : "बालक"})
          </div>
          <div className="timeline-row">
            <strong>परिवार:</strong> {household?.head_name_hi || household?.head_name || "—"}
          </div>
          {latest && (
            <div className="timeline-row">
              <strong>नवीनतम माप:</strong> वजन {latest.weight_kg} किग्रा · लंबाई {latest.len_ht_cm} सेमी
              {latest.muac_cm != null ? ` · MUAC ${latest.muac_cm} सेमी` : ""}
              {latest.oedema ? " · पैरों में सूजन" : ""}
            </div>
          )}
          <div className="timeline-row">
            <strong>रेफरल कारण:</strong> {risk.reasonHi}
          </div>
          <div className="timeline-row">
            <strong>सुझाया गया कदम:</strong> {risk.action.action_detail_hi}
          </div>
        </div>

        <p className="muted" style={{ marginTop: "6px" }}>
          नोट: यह पर्ची आंगनवाड़ी कार्यकर्ता के सहयोग के लिए है; अंतिम चिकित्सकीय निर्णय NRC चिकित्सा अधिकारी का होगा।
        </p>
      </article>

      <div className="stack no-print">
        <a
          href={whatsappHref}
          target="_blank"
          rel="noopener noreferrer"
          className="primary-btn"
          onClick={() => saveReferralStatus("SENT")}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            textDecoration: "none",
          }}
        >
          <MessageCircle size={18} aria-hidden="true" />
          <span>WhatsApp से भेजें (आशा / परिवार)</span>
        </a>

        <div className="row-between">
          <button
            type="button"
            className="secondary-btn"
            onClick={handlePrint}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
          >
            <Printer size={18} aria-hidden="true" />
            <span>प्रिंट / PDF</span>
          </button>

          <button
            type="button"
            className="secondary-btn"
            onClick={handleCopy}
            style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
          >
            {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
            <span>{copied ? "कॉपी हो गया" : "संदेश कॉपी करें"}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
