import { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Minus,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { TIER_ORDER } from "../lib/riskEngine.js";

const TIER_UI = {
  RED: { label: "तुरंत देखें", Icon: AlertTriangle },
  YELLOW: { label: "ध्यान दें", Icon: AlertCircle },
  GREEN: { label: "ठीक है", Icon: CheckCircle2 },
};

function cleanDisplayReason(reason = "") {
  return String(reason)
    .replace(/\s*\((?:SAM|MAM|Oedema|Overdue|NORMAL)\)/gi, "")
    .replace(/\bz-score\b/gi, "मानक स्कोर")
    .trim();
}

function getHeroActionLabel(risk) {
  if (risk.action?.requires_referral || risk.tier === "RED") {
    return "रेफरल बनाएँ";
  }
  if (risk.trigger === "FLATLINE" || risk.trigger === "SILENT_DROPOFF" || risk.ageMode === "HOME_VISIT") {
    return "घर जाकर माप लें";
  }
  if (risk.tier === "YELLOW") {
    return "दोबारा माप लें";
  }
  return "माप दर्ज करें";
}

function TierIndicator({ tier, forcePill = false }) {
  const info = TIER_UI[tier] || TIER_UI.GREEN;
  const Icon = info.Icon;
  if (forcePill || tier === "RED") {
    return (
      <span className={`tier-pill tier-${tier}`}>
        <Icon size={15} aria-hidden="true" />
        <span>{info.label}</span>
      </span>
    );
  }
  return (
    <span className={`tier-inline tier-inline-${tier}`}>
      <Icon size={15} aria-hidden="true" />
      <span>{info.label}</span>
    </span>
  );
}

function WeightTrend({ latestMeas, prevMeas }) {
  if (!latestMeas) return null;
  const delta =
    prevMeas && typeof prevMeas.weight_kg === "number"
      ? Number((latestMeas.weight_kg - prevMeas.weight_kg).toFixed(1))
      : null;

  let TrendIcon = Minus;
  let trendLabel = "वजन →";
  let trendColor = "var(--text-muted)";

  if (delta !== null) {
    if (delta > 0.1) {
      TrendIcon = TrendingUp;
      trendLabel = "वजन ↑";
      trendColor = "var(--tier-green)";
    } else if (delta < -0.05) {
      TrendIcon = TrendingDown;
      trendLabel = "वजन ↓";
      trendColor = "var(--tier-red)";
    }
  }

  return (
    <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: "4px", color: trendColor }}>
      <TrendIcon size={14} aria-hidden="true" />
      <span>{trendLabel}</span>
      {latestMeas.muac_cm != null && (
        <span style={{ color: "var(--text-muted)" }}>· MUAC {latestMeas.muac_cm}</span>
      )}
    </span>
  );
}

export default function AwwHome({
  evaluatedChildren,
  detailsMap = {},
  wardInfo,
  activeTab,
  onTabChange,
  onSelectChild,
  onOpenMeasure,
  onRefresh,
}) {
  const [localTab, setLocalTab] = useState("QUEUE");
  const tab = activeTab ?? localTab;
  const setTab = onTabChange ?? setLocalTab;

  const [absentIds, setAbsentIds] = useState(() => new Set());
  const [rollSaving, setRollSaving] = useState(false);
  const [rollSavedMsg, setRollSavedMsg] = useState("");
  const [allFilter, setAllFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const todayHindi = useMemo(
    () =>
      new Date().toLocaleDateString("hi-IN", {
        weekday: "long",
        day: "numeric",
        month: "long",
      }),
    [],
  );

  const topThree = useMemo(() => {
    return [...evaluatedChildren]
      .sort((a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier])
      .slice(0, 3);
  }, [evaluatedChildren]);

  const homeVisitList = useMemo(() => {
    return evaluatedChildren
      .filter((item) => item.risk.ageMode === "HOME_VISIT")
      .sort((a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier]);
  }, [evaluatedChildren]);

  const centreList = useMemo(() => {
    return evaluatedChildren
      .filter((item) => item.risk.ageMode === "CENTRE")
      .sort((a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier]);
  }, [evaluatedChildren]);

  const filteredAll = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...evaluatedChildren]
      .filter((item) => {
        if (allFilter !== "ALL" && item.risk.tier !== allFilter) return false;
        if (!q) return true;
        const nameHi = (item.child.name_hi || "").toLowerCase();
        const nameEn = (item.child.name || "").toLowerCase();
        return nameHi.includes(q) || nameEn.includes(q);
      })
      .sort((a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier]);
  }, [evaluatedChildren, allFilter, searchQuery]);

  function getMissedMealDays(childId) {
    const att = detailsMap[childId]?.attendance || [];
    return att.filter((a) => a.present === false || a.hcm_taken === false).length;
  }

  function toggleAbsent(childId) {
    setAbsentIds((prev) => {
      const next = new Set(prev);
      if (next.has(childId)) next.delete(childId);
      else next.add(childId);
      return next;
    });
    setRollSavedMsg("");
  }

  async function handleSaveRollCall() {
    if (!centreList.length) return;
    setRollSaving(true);
    setRollSavedMsg("");
    try {
      const today = new Date().toISOString().slice(0, 10);
      const nowIso = new Date().toISOString();
      const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const wardId = wardInfo?.ward_id || centreList[0].child.ward_id;
      const syncRows = [];
      const alertRows = [];
      const actionRows = [];

      const existingActions = await db.actions.where("status").equals("OPEN").toArray();
      const openHcmChildren = new Set(
        existingActions.filter((a) => a.trigger === "HCM_DROPOFF").map((a) => a.child_id),
      );

      const attendanceRows = centreList.map(({ child }) => {
        const isAbsent = absentIds.has(child.child_id);
        const attendanceId = createId(ID_PREFIXES.attendance);
        const meta = buildSyncMeta({ updated_at: nowIso });
        const row = {
          attendance_id: attendanceId,
          child_id: child.child_id,
          ward_id: wardId,
          centre_day_id: `cd_${wardId}_${today}`,
          date: today,
          present: !isAbsent,
          hcm_taken: !isAbsent,
          lethargic: false,
          ...meta,
        };
        syncRows.push({
          queue_id: createId(ID_PREFIXES.sync_queue),
          table: "attendance",
          record_id: `${child.child_id}:${today}`,
          operation: "UPSERT",
          status: "PENDING",
          created_at: nowIso,
          payload: row,
          ...meta,
        });

        const totalMissed = getMissedMealDays(child.child_id) + (isAbsent ? 1 : 0);
        if (isAbsent && totalMissed >= 4) {
          alertRows.push({
            alert_id: createId(ID_PREFIXES.alerts),
            child_id: child.child_id,
            ward_id: wardId,
            created: nowIso,
            type: "HCM_DROPOFF",
            tier: "YELLOW",
            acknowledged_at: null,
            escalated_to: null,
          });
          if (!openHcmChildren.has(child.child_id)) {
            const actMeta = buildSyncMeta({ updated_at: nowIso });
            const actRow = {
              action_id: createId(ID_PREFIXES.actions),
              child_id: child.child_id,
              ward_id: wardId,
              created: nowIso,
              trigger: "HCM_DROPOFF",
              tier: "YELLOW",
              action_code: "ACT_36_72M_YELLOW_HCM_DROPOFF",
              due: tomorrow,
              status: "OPEN",
              resolved_at: null,
              ...actMeta,
            };
            actionRows.push(actRow);
            syncRows.push({
              queue_id: createId(ID_PREFIXES.sync_queue),
              table: "actions",
              record_id: actRow.action_id,
              operation: "UPSERT",
              status: "PENDING",
              created_at: nowIso,
              payload: actRow,
              ...actMeta,
            });
          }
        }
        return row;
      });

      await db.transaction("rw", db.attendance, db.alerts, db.actions, db.sync_queue, async () => {
        await db.attendance.bulkPut(attendanceRows);
        if (alertRows.length > 0) await db.alerts.bulkPut(alertRows);
        if (actionRows.length > 0) await db.actions.bulkPut(actionRows);
        await db.sync_queue.bulkPut(syncRows);
      });

      const alertSuffix =
        alertRows.length > 0
          ? ` · ${alertRows.length} बच्चों के लिए कल सुबह गृह भेंट अलर्ट बना`
          : "";
      setRollSavedMsg(
        `शाबाश! उपस्थिति सहेजी गई (${centreList.length - absentIds.size} उपस्थित, ${absentIds.size} अनुपस्थित)${alertSuffix}`,
      );
      await onRefresh();
    } catch (err) {
      console.error("Failed to save roll call:", err);
      setRollSavedMsg("उपस्थिति सहेजने में समस्या आई। कृपया फिर कोशिश करें।");
    } finally {
      setRollSaving(false);
    }
  }

  // TODAY SCREEN ("आज")
  if (tab === "QUEUE") {
    const hero = topThree[0];
    const rest = topThree.slice(1, 3);

    return (
      <section className="stack" aria-labelledby="today-title">
        <div>
          <p className="muted">नमस्ते · {todayHindi}</p>
          <div className="row-between" style={{ marginTop: "2px" }}>
            <h1 id="today-title" className="page-title">
              आज के 3 काम
            </h1>
            <span className="muted">0/3 पूरे</span>
          </div>
        </div>

        {hero ? (
          <article className="hero-card">
            <TierIndicator tier={hero.risk.tier} forcePill />
            <div>
              <h2 style={{ fontSize: "22px" }}>
                {hero.child.name_hi || hero.child.name}
              </h2>
              <p className="muted">
                {hero.risk.ageMonths} माह · {hero.child.sex === "F" ? "बालिका" : "बालक"}
              </p>
            </div>
            <p className="reason-text reason-clamp">{cleanDisplayReason(hero.risk.reasonHi)}</p>
            <button
              type="button"
              className="primary-btn"
              onClick={() => onOpenMeasure(hero.child.child_id)}
            >
              {getHeroActionLabel(hero.risk)}
            </button>
            <button
              type="button"
              className="text-link-btn"
              onClick={() => onSelectChild(hero.child.child_id)}
            >
              पूरा विवरण
            </button>
          </article>
        ) : (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
            <p className="reason-text" style={{ fontWeight: 600 }}>
              शाबाश! आज के सभी काम पूरे हो गए
            </p>
          </div>
        )}

        {rest.length > 0 && (
          <div className="grouped-list">
            {rest.map(({ child, risk }) => {
              const displayName = child.name_hi || child.name;
              return (
                <button
                  key={child.child_id}
                  type="button"
                  className="grouped-row"
                  onClick={() => onSelectChild(child.child_id)}
                >
                  <span className={`avatar-circle avatar-${risk.tier}`} aria-hidden="true">
                    {displayName.charAt(0)}
                  </span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: "18px" }}>{displayName}</strong>
                    <span className="muted reason-clamp-2" style={{ marginTop: "2px" }}>
                      {cleanDisplayReason(risk.reasonHi)}
                    </span>
                  </span>
                  <ChevronRight size={20} color="#5c6670" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="quiet-link-btn"
          onClick={() => setTab("ALL")}
        >
          सभी बच्चे देखें ({evaluatedChildren.length})
        </button>
      </section>
    );
  }

  // CENTRE MODE ("केंद्र") — Compact 2-column Name Chip Grid + Sticky Save Bar
  if (tab === "CENTRE") {
    const presentCount = centreList.length - absentIds.size;
    return (
      <section className="stack" style={{ paddingBottom: "76px" }} aria-labelledby="centre-title">
        <div>
          <h1 id="centre-title" className="page-title">
            केंद्र उपस्थिति
          </h1>
          <p className="muted" style={{ fontWeight: 600, color: "var(--text-high-contrast)" }}>
            {presentCount} उपस्थित · {absentIds.size} अनुपस्थित
          </p>
        </div>

        {rollSavedMsg && (
          <div className="card" style={{ background: "var(--brand-tint)" }}>
            <p className="reason-text" style={{ color: "var(--brand-primary)", fontWeight: 600 }}>
              {rollSavedMsg}
            </p>
          </div>
        )}

        <div className="chip-grid">
          {centreList.map(({ child }) => {
            const isAbsent = absentIds.has(child.child_id);
            const missedDays = getMissedMealDays(child.child_id);
            return (
              <button
                key={child.child_id}
                type="button"
                className={`name-chip ${isAbsent ? "is-absent" : ""}`}
                onClick={() => toggleAbsent(child.child_id)}
              >
                <strong style={{ fontSize: "16px", lineHeight: 1.25 }}>
                  {child.name_hi || child.name}
                </strong>
                <span className="chip-status">
                  {isAbsent ? (
                    <>
                      <X size={14} aria-hidden="true" />
                      <span>अनुपस्थित</span>
                    </>
                  ) : (
                    <>
                      <Check size={14} aria-hidden="true" />
                      <span>उपस्थित</span>
                    </>
                  )}
                </span>
                {missedDays >= 4 && (
                  <span className="missed-tag">{missedDays} दिन गायब</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="sticky-bar sticky-bar-above-nav">
          <button
            type="button"
            className="primary-btn"
            onClick={handleSaveRollCall}
            disabled={rollSaving || centreList.length === 0}
          >
            {rollSaving
              ? "सहेजा जा रहा है..."
              : `उपस्थिति सहेजें (${absentIds.size} अनुपस्थित)`}
          </button>
        </div>
      </section>
    );
  }

  // HOME VISIT ("गृह भ्रमण (0-3 वर्ष)")
  if (tab === "HOME_VISIT") {
    return (
      <section className="stack" aria-labelledby="home-visit-title">
        <h1 id="home-visit-title" className="page-title">
          गृह भ्रमण (0-3 वर्ष)
        </h1>

        {homeVisitList.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
            <p className="reason-text">अभी कोई गृह भ्रमण बाकी नहीं है।</p>
          </div>
        ) : (
          <div className="grouped-list">
            {homeVisitList.map(({ child, risk }) => (
              <button
                key={child.child_id}
                type="button"
                className="grouped-row"
                onClick={() => onSelectChild(child.child_id)}
              >
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="row-between">
                    <strong style={{ fontSize: "18px" }}>{child.name_hi || child.name}</strong>
                    <TierIndicator tier={risk.tier} />
                  </span>
                  <span className="row-between" style={{ marginTop: "4px" }}>
                    <span className="muted reason-clamp-2" style={{ flex: 1 }}>
                      {cleanDisplayReason(risk.reasonHi)}
                    </span>
                    <WeightTrend latestMeas={risk.latestMeas} prevMeas={risk.prevMeas} />
                  </span>
                </span>
                <ChevronRight size={20} color="#5c6670" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </section>
    );
  }

  // ALL CHILDREN ("सभी बच्चे")
  return (
    <section className="stack" aria-labelledby="list-title">
      <div className="row-between">
        <h1 id="list-title" className="page-title">
          सभी बच्चे ({evaluatedChildren.length})
        </h1>
        <button type="button" className="text-link-btn" onClick={() => setTab("QUEUE")}>
          आज पर वापस
        </button>
      </div>

      <div className="stack">
        <input
          type="search"
          className="plain-input"
          placeholder="बच्चे का नाम खोजें..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="बच्चे का नाम खोजें"
        />
        <div className="segmented-bar" role="tablist" aria-label="स्थिति फ़िल्टर">
          {[
            { id: "ALL", label: "सभी" },
            { id: "RED", label: "तुरंत" },
            { id: "YELLOW", label: "सलाह" },
            { id: "GREEN", label: "ठीक" },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={allFilter === f.id}
              className={`seg-btn ${allFilter === f.id ? "active" : ""}`}
              onClick={() => setAllFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {filteredAll.length === 0 ? (
        <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
          <p className="reason-text">कोई बच्चा नहीं मिला।</p>
        </div>
      ) : (
        <div className="grouped-list">
          {filteredAll.map(({ child, risk }) => (
            <button
              key={child.child_id}
              type="button"
              className="grouped-row"
              onClick={() => onSelectChild(child.child_id)}
            >
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="row-between">
                  <strong style={{ fontSize: "18px" }}>{child.name_hi || child.name}</strong>
                  <TierIndicator tier={risk.tier} />
                </span>
                <span className="muted reason-clamp-2" style={{ marginTop: "2px" }}>
                  {risk.ageMonths} माह · {cleanDisplayReason(risk.reasonHi)}
                </span>
              </span>
              <ChevronRight size={20} color="#5c6670" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
