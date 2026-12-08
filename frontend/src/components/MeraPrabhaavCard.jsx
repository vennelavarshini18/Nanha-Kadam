import { IMPACT_BADGES } from "../lib/impact.js";
import { useEffect, useMemo, useState } from "react";
import { Award, CheckCircle2, Clock, Share2, Sparkles, TrendingUp } from "lucide-react";
import { isFeatureEnabled } from "../lib/features.js";
import { useLang } from "../lib/i18n.js";
import { computeLocalWorkerImpact, renderImpactPngBlob } from "../lib/impact.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import { StatTile, TierBadge } from "../ui/Primitives.jsx";

export default function MeraPrabhaavCard({
  evaluatedChildren = [],
  detailsMap = {},
  wardInfo = null,
  session = null,
  asof = "2026-10-15",
}) {
  const { lang, tr, pickName } = useLang();
  const impactEnabled = isFeatureEnabled("impact", true);
  const [serverImpact, setServerImpact] = useState(null);
  const [sharing, setSharing] = useState(false);
  const [shareMsg, setShareMsg] = useState("");

  const wardId = wardInfo?.ward_id || session?.wardId || "ward_3";

  const localStats = useMemo(
    () => computeLocalWorkerImpact({ evaluatedChildren, detailsMap, asof }),
    [evaluatedChildren, detailsMap, asof],
  );

  useEffect(() => {
    if (!impactEnabled || typeof navigator === "undefined" || !navigator.onLine) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await getAuthToken(session || { scope: "AWW", wardId });
        const res = await fetch(
          apiUrl(`/api/v1/impact/me?month=${encodeURIComponent(localStats.month)}`),
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (res.ok && !cancelled) {
          setServerImpact(await res.json());
        }
      } catch {
        // Offline-first or endpoint unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [impactEnabled, session, wardId, localStats.month]);

  if (!impactEnabled) return null;

  const stats = serverImpact
    ? {
        ...localStats,
        ...serverImpact,
        improved: serverImpact.improved ?? localStats.improved,
        children_followed: serverImpact.children_followed ?? localStats.children_followed,
        flagged_early: serverImpact.flagged_early ?? localStats.flagged_early,
        actions_closed: serverImpact.actions_closed ?? localStats.actions_closed,
      }
    : localStats;

  const verifiedAt = stats.verified_at || null;
  const praiseNote = stats.praise_note || "";
  const isVerified = Boolean(verifiedAt);

  async function handleShareCard() {
    if (!isVerified || sharing) return;
    setSharing(true);
    setShareMsg("");
    try {
      const workerName = pickName(wardInfo) || wardInfo?.name_hi || tr("आंगनवाड़ी कार्यकर्ता", "AWW");
      const wardLabel = wardInfo?.name_hi || wardInfo?.name || wardId;
      const blob = await renderImpactPngBlob({
        workerName,
        wardLabel,
        metrics: stats,
        verifiedAt,
        praiseNote,
        lang,
      });
      if (!blob) {
        setShareMsg(tr("कार्ड तैयार नहीं हो सका।", "Could not generate image card."));
        return;
      }
      const fileName = `nanha_kadam_impact_${wardId}_${stats.month}.png`;
      if (typeof navigator !== "undefined" && navigator.canShare && typeof File !== "undefined") {
        const file = new File([blob], fileName, { type: "image/png" });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: tr("नन्हा कदम — मेरा प्रभाव", "Nanha Kadam — My Impact"),
            text: tr(
              `इस महीने ${stats.improved} बच्चों की स्थिति सुधरी।`,
              `${stats.improved} children improved this month.`,
            ),
            files: [file],
          });
          setShareMsg(tr("कार्ड साझा किया गया ✓", "Impact card shared ✓"));
          return;
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setShareMsg(tr("PNG कार्ड डाउनलोड हो गया ✓", "PNG card downloaded ✓"));
    } catch {
      setShareMsg(tr("साझा करना रद्द हुआ।", "Share cancelled."));
    } finally {
      setSharing(false);
    }
  }

  return (
    <article
      className="card stack"
      style={{
        background: "#E6ECE8",
        borderColor: "#C5D3CA",
      }}
    >
      <div className="row-between" style={{ flexWrap: "wrap", gap: "6px" }}>
        <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#2F483B" }}>
          <Award size={18} aria-hidden="true" />
          <span>{tr("मेरा प्रभाव", "My Impact (Mera Prabhaav)")}</span>
        </strong>
        {isVerified ? (
          <TierBadge
            tier="GREEN"
            Icon={CheckCircle2}
            label={tr("सत्यापित ✓", "Verified ✓")}
          />
        ) : (
          <span className="tier-inline tier-inline-YELLOW">
            <Clock size={14} aria-hidden="true" />
            <span>{tr("प्रतीक्षित", "Pending verification")}</span>
          </span>
        )}
      </div>

      <div className="tile-grid">
        <StatTile
          label={tr("निगरानी में बच्चे", "Followed")}
          value={stats.children_followed}
          sub={tr("स्वच्छ माप/भेंट", "Clean checkups")}
        />
        <StatTile
          label={tr("समय से पहले पहचान", "Flagged Early")}
          value={stats.flagged_early}
          sub={tr("L2/L3 चेतावनी", "Early drift alerts")}
        />
        <StatTile
          label={tr("सुधार (21+ दिन)", "Improved (21d+)")}
          value={stats.improved}
          sub={tr("पीले/लाल से बेहतर स्तर", "Clean tier recovery")}
        />
        <StatTile
          label={tr("पूर्ण फॉलो-अप", "Closed Actions")}
          value={stats.actions_closed}
          sub={
            stats.visits_confirmed > 0
              ? tr(`${stats.visits_confirmed} स्थान-पुष्ट भेंट`, `${stats.visits_confirmed} verified visits`)
              : tr("गृह भेंट एवं फॉलो-अप", "Home-visit follow-ups")
          }
        />
      </div>

      {stats.on_time_streak > 0 && <p className="muted">{tr(
        `लगातार ${stats.on_time_streak} फॉलो-अप समय पर`,
        `${stats.on_time_streak} consecutive on-time follow-ups`,
      )}</p>}
      {(stats.badges || []).map((badge) => IMPACT_BADGES[badge] && (
        <span key={badge} className="tier-inline tier-inline-GREEN">{tr(...IMPACT_BADGES[badge])}</span>
      ))}
      {praiseNote && (
        <div
          className="action-box"
          style={{ background: "#FFFFFF", borderColor: "#2F483B", display: "flex", gap: "8px", alignItems: "flex-start" }}
        >
          <Sparkles size={16} color="#2F483B" style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
          <div>
            <strong style={{ fontSize: "13px", color: "#2F483B" }}>
              {tr("मुख्य सेविका प्रोत्साहन संदेश:", "Supervisor Praise:")}
            </strong>
            <p className="muted" style={{ color: "#1E2925", marginTop: "2px" }}>
              {praiseNote}
            </p>
          </div>
        </div>
      )}

      <p className="muted" style={{ color: "#2F483B" }}>
        <TrendingUp size={14} style={{ verticalAlign: "middle", marginRight: "4px" }} aria-hidden="true" />
        {tr(
          `इस महीने ${stats.improved} बच्चों की स्थिति सुधरी है और ${stats.flagged_early} बच्चों में समय से पहले जोखिम की पहचान हुई।`,
          `This month, ${stats.improved} child(ren) improved and ${stats.flagged_early} child(ren) were flagged early.`,
        )}
      </p>

      <div className="row-between" style={{ flexWrap: "wrap", gap: "8px" }}>
        <button
          type="button"
          className="secondary-btn"
          disabled={!isVerified || sharing}
          onClick={handleShareCard}
          title={
            isVerified
              ? tr("PNG कार्ड साझा करें", "Share verified PNG card")
              : tr("सुपरवाइज़र सत्यापन के बाद साझा करें", "Available after supervisor verification")
          }
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            opacity: isVerified ? 1 : 0.6,
          }}
        >
          <Share2 size={15} aria-hidden="true" />
          <span>
            {isVerified
              ? tr("प्रभाव कार्ड साझा करें (PNG)", "Share Card (PNG)")
              : tr("सत्यापन बाकी (साझा बंद)", "Verification pending")}
          </span>
        </button>
        {shareMsg && <span className="muted" style={{ fontSize: "12px" }}>{shareMsg}</span>}
      </div>

      <p className="muted" style={{ fontSize: "11px", color: "#4A5A53" }}>
        {tr(
          "संकेतक सिर्फ़ सहायता के लिए हैं, मूल्यांकन के लिए नहीं।",
          "Indicators are for support only, not worker evaluation.",
        )}
      </p>
    </article>
  );
}
