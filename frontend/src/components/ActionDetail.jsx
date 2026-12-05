import { useState } from "react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, Clock, FileText, MapPin } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { recordSoftHomeVisit } from "../lib/geoHelper.js";

const TIER_UI = {
  RED: { label: "तुरंत देखें", Icon: AlertTriangle },
  YELLOW: { label: "ध्यान दें", Icon: AlertCircle },
  GREEN: { label: "ठीक है", Icon: CheckCircle2 },
};

export default function ActionDetail({
  child,
  household,
  risk,
  actions = [],
  onBack,
  onOpenMeasure,
  onOpenReferral,
  onUpdated,
}) {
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
          <span>वापस</span>
        </button>
      </div>

      <article className="hero-card">
        {risk.tier === "RED" ? (
          <span className={`tier-pill tier-${risk.tier}`}>
            <TierIcon size={15} aria-hidden="true" />
            <span>{tierInfo.label}</span>
          </span>
        ) : (
          <span className={`tier-inline tier-inline-${risk.tier}`}>
            <TierIcon size={16} aria-hidden="true" />
            <span>{tierInfo.label}</span>
          </span>
        )}

        <div>
          <h1 id="action-detail-title" className="page-title">
            {child.name_hi || child.name}
          </h1>
          <p className="muted">{risk.ageMonths} माह</p>
        </div>

        <div className="stack">
          <strong>कारण</strong>
          <p className="reason-text">{risk.reasonHi}</p>
        </div>

        <div className="action-box">
          <strong style={{ display: "block" }}>{risk.action.action_title_hi}</strong>
          <p className="muted" style={{ marginTop: "6px", color: "var(--text-high-contrast)" }}>
            {risk.action.action_detail_hi}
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
            <span>NRC रेफरल पर्ची बनाएँ</span>
          </button>
        )}
      </article>

      {gpsBadge && (
        <div className="card" style={{ display: "flex", alignItems: "center", gap: "8px", background: "var(--brand-tint)" }}>
          <MapPin size={18} color="var(--brand-primary)" aria-hidden="true" />
          <strong style={{ color: "var(--brand-primary)", fontSize: "15px" }}>{gpsBadge}</strong>
        </div>
      )}

      <div className="card stack">
        <div className="row-between">
          <strong>कार्रवाई की स्थिति</strong>
          <span className="info-pill">
            <Clock size={14} aria-hidden="true" />
            <span>
              {isDoneWaitingRemeasure ? "पूर्ण — दोबारा माप बाकी" : "लंबित (खुला हुआ)"}
            </span>
          </span>
        </div>
        <p className="muted">
          यह कार्रवाई तब तक खुली रहेगी जब तक बच्चे का नया माप दर्ज न हो जाए।
        </p>
      </div>

      <div className="sticky-bar">
        {isDoneWaitingRemeasure ? (
          <button
            type="button"
            className="primary-btn"
            onClick={() => onOpenMeasure(child.child_id)}
          >
            नया माप दर्ज करें
          </button>
        ) : (
          <button
            type="button"
            className="primary-btn"
            onClick={handleMarkDone}
            disabled={saving}
          >
            {saving ? "सहेजा जा रहा है..." : "काम पूरा हुआ चिह्नित करें"}
          </button>
        )}
      </div>
    </section>
  );
}
