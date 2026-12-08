import { canPrepareChildReferral, referralContext } from "../lib/referrals.js";
import { useState } from "react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, Clock, FileText, MapPin } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { isFeatureEnabled } from "../lib/features.js";
import { recordSoftHomeVisit } from "../lib/geoHelper.js";
import { useLang } from "../lib/i18n.js";
import LocalFoodCard from "./LocalFoodCard.jsx";
import SunaiyePlayer from "./SunaiyePlayer.jsx";

const TIER_UI = {
  RED: { label_hi: "तुरंत देखें", label_en: "Urgent", Icon: AlertTriangle },
  YELLOW: { label_hi: "ध्यान दें", label_en: "Watch", Icon: AlertCircle },
  GREEN: { label_hi: "ठीक है", label_en: "Healthy", Icon: CheckCircle2 },
};

const OVERRIDE_REASONS = [
  {
    code: "MIGRATED_TEMPORARILY",
    hi: "परिवार अस्थायी रूप से बाहर गया है",
    en: "Family temporarily migrated",
  },
  {
    code: "ALREADY_IN_NRC_HOSPITAL",
    hi: "बच्चा पहले से NRC / अस्पताल में भर्ती है",
    en: "Child already admitted to NRC / hospital",
  },
  {
    code: "REFERRAL_DECLINED_COUNSELLED",
    hi: "परिवार ने रेफरल से मना किया (परामर्श दिया गया)",
    en: "Family declined referral (counselled)",
  },
  {
    code: "CONTEXT_NOT_APPLICABLE",
    hi: "यह कार्रवाई वर्तमान स्थिति में लागू नहीं है",
    en: "Action not applicable in current context",
  },
];

export default function ActionDetail({
  child,
  household,
  risk,
  actions = [],
  counsellingPlays = [],
  session = null,
  readOnly = false,
  onBack,
  backLabel = null,
  onOpenMeasure,
  onOpenReferral,
  onUpdated,
}) {
  const { lang, tr, pickName } = useLang();
  const [saving, setSaving] = useState(false);
  const [gpsBadge, setGpsBadge] = useState("");
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState(OVERRIDE_REASONS[0].code);
  const [overrideNote, setOverrideNote] = useState("");

  const activeAction =
    [...actions]
      .sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")))
      .find((a) => a.status !== "RE_MEASURED") || null;

  const isDoneWaitingRemeasure = activeAction?.status === "DONE";
  const isOverridden = Boolean(activeAction?.override_not_applicable);
  const tierInfo = TIER_UI[risk.tier] || TIER_UI.GREEN;
  const TierIcon = tierInfo.Icon;
  const referral = referralContext(risk);

  async function handleMarkDone() {
    if (readOnly) return;
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      const meta = buildSyncMeta({
        updated_at: nowIso,
        version: (activeAction?.version ?? 0) + 1,
        client_uuid: activeAction?.client_uuid,
      });

      const actionRow = {
        action_id: activeAction?.action_id || createId(ID_PREFIXES.actions),
        child_id: child.child_id,
        ward_id: child.ward_id,
        created: activeAction?.created || nowIso,
        trigger: activeAction?.trigger || risk.trigger || "ROUTINE",
        tier: risk.tier,
        action_code: risk.action.action_code,
        due: activeAction?.due || due,
        status: "DONE",
        resolved_at: nowIso,
        ...meta,
      };

      const syncRow = {
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "actions",
        record_id: actionRow.action_id,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        payload: actionRow,
        ...meta,
      };

      await db.transaction("rw", db.actions, db.sync_queue, async () => {
        await db.actions.put(actionRow);
        await db.sync_queue.put(syncRow);
      });

      // Soft GPS visit confirmation for 0-3 Home Visit mode (never blocks saving)
      if (risk.ageMode === "HOME_VISIT") {
        const { badgeText } = await recordSoftHomeVisit({
          child,
          household,
          outcome: "ACTION_DONE",
          userId: session?.userId,
        });
        setGpsBadge(badgeText);
      }

      await onUpdated();
    } catch (err) {
      console.error("Failed to mark action done:", err);
    } finally {
      setSaving(false);
    }
  }

  async function handleOverrideNotApplicable() {
    if (readOnly || !overrideReason) return;
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      const meta = buildSyncMeta({
        updated_at: nowIso,
        version: (activeAction?.version ?? 0) + 1,
        client_uuid: activeAction?.client_uuid,
      });

      // Keep risk.tier unchanged (Layered Authority: worker override never lowers L1)
      const actionRow = {
        action_id: activeAction?.action_id || createId(ID_PREFIXES.actions),
        child_id: child.child_id,
        ward_id: child.ward_id,
        created: activeAction?.created || nowIso,
        trigger: activeAction?.trigger || risk.trigger || "ROUTINE",
        tier: risk.tier,
        action_code: risk.action.action_code,
        due: activeAction?.due || due,
        status: "DONE",
        resolved_at: nowIso,
        override_not_applicable: true,
        override_reason: overrideReason,
        override_note: overrideNote.trim() || null,
        override_by: session?.userId || "aww",
        override_at: nowIso,
        ...meta,
      };

      const syncRow = {
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "actions",
        record_id: actionRow.action_id,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        payload: actionRow,
        ...meta,
      };

      await db.transaction("rw", db.actions, db.sync_queue, async () => {
        await db.actions.put(actionRow);
        await db.sync_queue.put(syncRow);
      });

      setOverrideOpen(false);
      setOverrideNote("");
      await onUpdated();
    } catch (err) {
      console.error("Failed to log override:", err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="stack" style={{ paddingBottom: "88px" }} aria-labelledby="action-detail-title">
      <div>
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

      <article className="hero-card">
        {risk.tier === "RED" ? (
          <span className={`tier-pill tier-${risk.tier}`}>
            <TierIcon size={15} aria-hidden="true" />
            <span>{lang === "en" ? tierInfo.label_en : tierInfo.label_hi}</span>
          </span>
        ) : (
          <span className={`tier-inline tier-inline-${risk.tier}`}>
            <TierIcon size={16} aria-hidden="true" />
            <span>{lang === "en" ? tierInfo.label_en : tierInfo.label_hi}</span>
          </span>
        )}

        <div>
          <h1 id="action-detail-title" className="page-title">
            {pickName(child)}
          </h1>
          <p className="muted">
            {risk.ageMonths} {tr("माह", "mo")}
          </p>
        </div>

        <div className="stack">
          <strong>{tr("कारण", "Reason")}</strong>
          <p className="reason-text">{lang === "en" ? risk.reasonEn : risk.reasonHi}</p>
        </div>

        <div className="action-box">
          <strong style={{ display: "block" }}>
            {lang === "en" ? risk.action.action_title_en : risk.action.action_title_hi}
          </strong>
          <p className="muted" style={{ marginTop: "6px", color: "var(--text-high-contrast)" }}>
            {lang === "en" ? risk.action.action_detail_en : risk.action.action_detail_hi}
          </p>
        </div>

        {canPrepareChildReferral(child) && onOpenReferral && (
          <button
            type="button"
            className="secondary-btn"
            onClick={() => onOpenReferral(child.child_id)}
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
          >
            <FileText size={18} aria-hidden="true" />
            <span>{tr(referral.title_hi, referral.title_en)}</span>
          </button>
        )}
      </article>

      {isFeatureEnabled("sunaiye", true) && (
        <SunaiyePlayer
          child={child}
          risk={risk}
          session={session}
          plays={counsellingPlays}
          readOnly={readOnly}
          onLogged={() => onUpdated?.()}
        />
      )}

      <LocalFoodCard ageMonths={risk.ageMonths} trigger={risk.trigger} />

      {gpsBadge && (
        <div className="card" style={{ display: "flex", alignItems: "center", gap: "8px", background: "var(--brand-tint)" }}>
          <MapPin size={18} color="var(--brand-primary)" aria-hidden="true" />
          <strong style={{ color: "var(--brand-primary)", fontSize: "15px" }}>
            {tr(gpsBadge, "Visit confirmed (GPS)")}
          </strong>
        </div>
      )}

      <div className="card stack">
        <div className="row-between">
          <strong>{tr("कार्रवाई की स्थिति", "Action Status")}</strong>
          <span className="info-pill">
            <Clock size={14} aria-hidden="true" />
            <span>
              {isDoneWaitingRemeasure
                ? tr("पूर्ण — दोबारा माप बाकी", "Done — Re-measure pending")
                : tr("लंबित (खुला हुआ)", "Pending (Open)")}
            </span>
          </span>
        </div>
        <p className="muted">
          {tr(
            "सिंक के बाद नए माप की समीक्षा होगी। जोखिम स्तर कम होने पर यह फॉलो-अप पूरा होगा।",
            "After sync, the new measurement is reviewed. A lower risk tier completes this follow-up.",
          )}
        </p>

        {isOverridden && (
          <div className="rounded-xl border border-[#C5D3CA] bg-[#E6ECE8] px-3 py-2 text-xs text-[#2F483B] space-y-1">
            <strong>
              {tr(
                "लागू नहीं चिह्नित — कारण ऑडिट में दर्ज (L1 स्तर अपरिवर्तित)",
                "Marked Not Applicable — Reason logged in audit trail (L1 unchanged)",
              )}
            </strong>
            <div>
              {tr("कारण:", "Reason:")}{" "}
              {OVERRIDE_REASONS.find((r) => r.code === activeAction.override_reason)?.[
                lang === "en" ? "en" : "hi"
              ] || activeAction.override_reason}
            </div>
          </div>
        )}

        {!isDoneWaitingRemeasure && !readOnly && (
          <div className="pt-1 border-t border-[#E5DFD6]">
            <button
              type="button"
              className="secondary-btn w-full text-xs"
              onClick={() => setOverrideOpen((v) => !v)}
            >
              {overrideOpen
                ? tr("ओवरराइड रद्द करें", "Cancel Override")
                : tr("लागू नहीं / Not Applicable (कारण दर्ज करें)", "Not Applicable / Override with Reason")}
            </button>

            {overrideOpen && (
              <div className="mt-3 space-y-2.5 rounded-xl border border-[#E5DFD6] bg-[#FAF8F5] p-3">
                <label className="block text-xs font-bold text-[#1C2522]">
                  {tr("लागू न होने का कारण चुनें", "Select Override Reason")}
                  <select
                    className="mt-1 w-full rounded-xl border border-[#E5DFD6] bg-[#FDF8F3] px-3 py-2 text-xs text-[#1C2522]"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                  >
                    {OVERRIDE_REASONS.map((r) => (
                      <option key={r.code} value={r.code}>
                        {lang === "en" ? r.en : r.hi}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-bold text-[#1C2522]">
                  {tr("संक्षिप्त टिप्पणी (वैकल्पिक)", "Short Note (optional)")}
                  <input
                    type="text"
                    className="mt-1 w-full rounded-xl border border-[#E5DFD6] bg-[#FDF8F3] px-3 py-2 text-xs text-[#1C2522]"
                    placeholder={tr("उदा. नानी के घर गए हैं", "e.g., visiting relatives")}
                    value={overrideNote}
                    onChange={(e) => setOverrideNote(e.target.value)}
                    maxLength={200}
                  />
                </label>

                <button
                  type="button"
                  className="secondary-btn w-full text-xs font-bold"
                  onClick={handleOverrideNotApplicable}
                  disabled={saving}
                >
                  {saving
                    ? tr("सहेजा जा रहा है...", "Saving...")
                    : tr("लागू नहीं के रूप में सहेजें (L1 अपरिवर्तित)", "Log Not Applicable (Keep L1)")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="sticky-bar">
        {isDoneWaitingRemeasure ? (
          <button
            type="button"
            className="primary-btn"
            disabled={readOnly}
            onClick={() => onOpenMeasure(child.child_id)}
          >
            {readOnly ? tr("रीप्ले मोड में नया माप बंद है", "Read-Only in Replay Mode") : tr("नया माप दर्ज करें", "Record New Measurement")}
          </button>
        ) : (
          <button
            type="button"
            className="primary-btn"
            onClick={handleMarkDone}
            disabled={readOnly || saving}
          >
            {readOnly
              ? tr("रीप्ले मोड में बदलाव बंद है", "Read-Only in Replay Mode")
              : saving
                ? tr("सहेजा जा रहा है...", "Saving...")
                : tr("काम पूरा हुआ चिह्नित करें", "Mark Action Done")}
          </button>
        )}
      </div>
    </section>
  );
}
