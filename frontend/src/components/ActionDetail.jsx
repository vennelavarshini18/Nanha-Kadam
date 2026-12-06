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

export default function ActionDetail({
  child,
  household,
  risk,
  actions = [],
  counsellingPlays = [],
  session = null,
  readOnly = false,
  onBack,
  onOpenMeasure,
  onOpenReferral,
  onUpdated,
}) {
  const { lang, tr, pickName } = useLang();
  const [saving, setSaving] = useState(false);
  const [gpsBadge, setGpsBadge] = useState("");

  const activeAction =
    [...actions]
      .sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")))
      .find((a) => a.status !== "RE_MEASURED") || null;

  const isDoneWaitingRemeasure = activeAction?.status === "DONE";
  const tierInfo = TIER_UI[risk.tier] || TIER_UI.GREEN;
  const TierIcon = tierInfo.Icon;
  const showReferral = risk.tier === "RED" || Boolean(risk.action?.requires_referral);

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
        resolved_at: null,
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
          <span>{tr("वापस", "Back")}</span>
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

        {showReferral && onOpenReferral && (
          <button
            type="button"
            className="secondary-btn"
            onClick={() => onOpenReferral(child.child_id)}
            style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
          >
            <FileText size={18} aria-hidden="true" />
            <span>{tr("NRC रेफरल पर्ची बनाएँ", "Create NRC Referral Slip")}</span>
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
            "यह कार्रवाई तब तक खुली रहेगी जब तक बच्चे का नया माप दर्ज न हो जाए।",
            "This action stays open until a new measurement is recorded for the child.",
          )}
        </p>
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
