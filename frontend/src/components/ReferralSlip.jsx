import { useState } from "react";
import { ArrowLeft, Check, Copy, MessageCircle, Printer } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";

export default function ReferralSlip({
  child,
  household,
  wardInfo,
  risk,
  referrals = [],
  readOnly = false,
  onBack,
  backLabel = null,
  onSaved,
}) {
  const { lang, tr, pickName } = useLang();
  const existingRef =
    [...referrals]
      .sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")))[0] || null;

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
      "नन्हा कदम — NRC रेफरल पर्ची",
      `बच्चा: ${childName} (${risk.ageMonths} माह, ${child.sex === "F" ? "बालिका" : "बालक"})`,
      `केंद्र: ${wardName}`,
      latest
        ? `माप: वजन ${latest.weight_kg} किग्रा, लंबाई ${latest.len_ht_cm} सेमी${latest.muac_cm != null ? `, MUAC ${latest.muac_cm} सेमी` : ""}`
        : "",
      `कारण: ${risk.reasonHi}`,
      `कदम: ${risk.action.action_title_hi}`,
      "कृपया परिवार व आशा दीदी के साथ नजदीकी NRC केंद्र भेजें।",
    ],
    [
      "Nanha Kadam — NRC Referral Slip",
      `Child: ${childName} (${risk.ageMonths} mo, ${child.sex === "F" ? "Girl" : "Boy"})`,
      `Centre: ${wardName}`,
      latest
        ? `Measurements: Weight ${latest.weight_kg} kg, Length/Ht ${latest.len_ht_cm} cm${latest.muac_cm != null ? `, MUAC ${latest.muac_cm} cm` : ""}`
        : "",
      `Reason: ${risk.reasonEn}`,
      `Action: ${risk.action.action_title_en}`,
      "Please escort the family and ASHA worker to the nearest NRC facility.",
    ],
  )
    .filter(Boolean)
    .join("\n");

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(summaryText)}`;

  async function saveReferralStatus(nextStatus) {
    if (readOnly) return;
    setSaveError(false);
    try {
      const savedStatus = await db.transaction("rw", db.referrals, db.sync_queue, async () => {
        const saved = await db.referrals.where("child_id").equals(child.child_id).filter((ref) => !ref.deleted_at).sortBy("created");
        const current = saved.at(-1) || existingRef;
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
          facility_id: current?.facility_id || "fac_nrc_01",
          created: current?.created || nowIso,
          criteria: current?.criteria || risk.trigger || "SAM_REFERRAL",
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

  function handlePrint() {
    if (!readOnly) {
      saveReferralStatus("GENERATED");
    }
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
              {tr("नन्हा कदम · पोषण पुनर्वास केंद्र (NRC) रेफरल", "Nanha Kadam · Nutrition Rehabilitation Centre (NRC) Referral")}
            </p>
            <h1 id="referral-title" className="page-title">
              {tr("NRC रेफरल पर्ची", "NRC Referral Slip")}
            </h1>
          </div>
          <span className="tier-pill tier-RED">{status}</span>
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
            <strong>{tr("रेफरल कारण:", "Referral Reason:")}</strong> {lang === "en" ? risk.reasonEn : risk.reasonHi}
          </div>
          <div className="timeline-row">
            <strong>{tr("सुझाया गया कदम:", "Recommended Action:")}</strong>{" "}
            {lang === "en" ? risk.action.action_detail_en : risk.action.action_detail_hi}
          </div>
        </div>

        <p className="muted" style={{ marginTop: "6px" }}>
          {tr(
            "नोट: यह पर्ची आंगनवाड़ी कार्यकर्ता के सहयोग के लिए है; अंतिम चिकित्सकीय निर्णय NRC चिकित्सा अधिकारी का होगा।",
            "Note: This slip supports the Anganwadi worker; final clinical diagnosis rests with the NRC medical officer.",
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

        {!readOnly && status === "GENERATED" && (
          <button type="button" className="secondary-btn" onClick={() => saveReferralStatus("SENT")}>
            {tr("भेजने की पुष्टि करें", "Confirm referral was sent")}
          </button>
        )}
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
