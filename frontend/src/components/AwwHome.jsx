import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Minus,
  Navigation,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { isFeatureEnabled } from "../lib/features.js";
import {
  filterAndSortHomeVisits,
  getHomeVisitCounts,
  normalizeTier,
} from "../lib/homeVisits.js";
import { useLang } from "../lib/i18n.js";
import { evaluateChildRisk, TIER_ORDER } from "../lib/riskEngine.js";
import { planHomeVisitRoute } from "../lib/stretchFeatures.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import PoochhiyeModal from "./PoochhiyeModal.jsx";
import { TierBadge } from "../ui/Primitives.jsx";

const TIER_UI = {
  RED: { label_hi: "तुरंत देखें", label_en: "Urgent", Icon: AlertTriangle },
  YELLOW: { label_hi: "ध्यान दें", label_en: "Watch", Icon: AlertCircle },
  GREEN: { label_hi: "ठीक है", label_en: "Healthy", Icon: CheckCircle2 },
};

function cleanDisplayReason(reason = "", lang = "hi") {
  let out = String(reason).replace(/\s*\((?:SAM|MAM|Oedema|Overdue|NORMAL)\)/gi, "");
  if (lang !== "en") {
    out = out.replace(/\bz-score\b/gi, "मानक स्कोर");
  }
  return out.trim();
}

function getHeroActionLabel(risk, tr) {
  if (risk.action?.requires_referral || risk.tier === "RED") {
    return tr("रेफरल बनाएँ", "Create Referral");
  }
  if (risk.trigger === "FLATLINE" || risk.trigger === "SILENT_DROPOFF" || risk.ageMode === "HOME_VISIT") {
    return tr("घर जाकर माप लें", "Visit & Measure");
  }
  if (risk.tier === "YELLOW") {
    return tr("दोबारा माप लें", "Re-measure");
  }
  return tr("माप दर्ज करें", "Record Measurement");
}

function TierIndicator({ tier, forcePill = false }) {
  const { lang } = useLang();
  const normTier = normalizeTier(tier);
  const info = TIER_UI[normTier] || TIER_UI.GREEN;
  const label = lang === "en" ? info.label_en : info.label_hi;
  const Icon = info.Icon;
  return <TierBadge tier={normTier} label={label} Icon={Icon} solid={forcePill && normTier === "RED"} />;
}

function ForecastChip({ risk, tr, compact = true }) {
  if (!isFeatureEnabled("forecast") || risk.tier !== "YELLOW" || !risk.forecast) return null;
  return (
    <span
      className="info-pill"
      style={compact ? { fontSize: "12px" } : undefined}
      title={tr("अनुमान, गारंटी नहीं", "Estimate, not a guarantee")}
    >
      ~{risk.forecast.weeksLow}–{risk.forecast.weeksHigh} {tr("सप्ताह", "wk")}
    </span>
  );
}

function WeightTrend({ latestMeas, prevMeas }) {
  const { tr } = useLang();
  if (!latestMeas) return null;
  const delta =
    prevMeas && typeof prevMeas.weight_kg === "number"
      ? Number((latestMeas.weight_kg - prevMeas.weight_kg).toFixed(1))
      : null;

  let TrendIcon = Minus;
  let trendLabel = tr("वजन →", "Wt →");
  let trendColor = "var(--text-muted)";

  if (delta !== null) {
    if (delta > 0.1) {
      TrendIcon = TrendingUp;
      trendLabel = tr("वजन ↑", "Wt ↑");
      trendColor = "var(--tier-green)";
    } else if (delta < -0.05) {
      TrendIcon = TrendingDown;
      trendLabel = tr("वजन ↓", "Wt ↓");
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
  session = null,
  asof = "2026-10-15",
  readOnly = false,
  activeTab,
  onTabChange,
  onSelectChild,
  onOpenMeasure,
  onOpenReferral = null,
  onStartVhsnd = null,
  onRefresh,
}) {
  const { lang, tr, pickName } = useLang();
  const readinessEnabled = isFeatureEnabled("readiness");
  const thrViewEnabled = isFeatureEnabled("thr_view");
  const lethargyEnabled = isFeatureEnabled("lethargy");
  const poochhiyeEnabled = isFeatureEnabled("poochhiye");
  const routeEnabled = isFeatureEnabled("route", false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [poochhiyeOpen, setPoochhiyeOpen] = useState(false);
  const [myReadiness, setMyReadiness] = useState(null);
  const [activityByChild, setActivityByChild] = useState({});
  const [dangerPromptMsg, setDangerPromptMsg] = useState("");
  const [supplyOpen, setSupplyOpen] = useState(false);
  const [supplyKind, setSupplyKind] = useState("STOCKOUT");
  const [supplyNote, setSupplyNote] = useState("");
  const [supplyStatusMsg, setSupplyStatusMsg] = useState("");

  useEffect(() => {
    if (!readinessEnabled || typeof navigator === "undefined" || !navigator.onLine) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await getAuthToken(
          session || (wardInfo ? { scope: "AWW", wardId: wardInfo.ward_id } : null),
        );
        const res = await fetch(apiUrl("/api/v1/readiness/me"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok && !cancelled) {
          setMyReadiness(await res.json());
        }
      } catch {
        // Offline / unreachable: hide or degrade gracefully
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [readinessEnabled, wardInfo?.ward_id, session]);
  const [localTab, setLocalTab] = useState("QUEUE");
  const tab = activeTab ?? localTab;
  const setTab = onTabChange ?? setLocalTab;

  const [absentIds, setAbsentIds] = useState(() => new Set());
  const [rollSaving, setRollSaving] = useState(false);
  const [rollSavedMsg, setRollSavedMsg] = useState("");
  const [allFilter, setAllFilter] = useState("ALL");
  const [homeVisitFilter, setHomeVisitFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const todayIso = String(asof || "2026-10-15").slice(0, 10);
  const todayDisplay = useMemo(
    () =>
      new Date(`${todayIso}T00:00:00Z`).toLocaleDateString(lang === "en" ? "en-IN" : "hi-IN", {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: "UTC",
      }),
    [lang, todayIso],
  );

  const topThree = useMemo(() => {
    return [...evaluatedChildren]
      .sort((a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier])
      .slice(0, 3);
  }, [evaluatedChildren]);

  const topDoneCount = useMemo(() => {
    return topThree.filter(({ child }) => {
      const detail = detailsMap[child.child_id] || {};
      const hasActionDoneToday = (detail.actions || []).some(
        (a) =>
          (a.status === "DONE" || a.status === "RE_MEASURED") &&
          String(a.updated_at || "").slice(0, 10) === todayIso,
      );
      const hasMeasToday = (detail.measurements || []).some(
        (m) => String(m.date || m.measured_at || "").slice(0, 10) === todayIso,
      );
      const hasReferralToday = (detail.referrals || []).some(
        (r) => String(r.updated_at || r.created || "").slice(0, 10) === todayIso,
      );
      return hasActionDoneToday || hasMeasToday || hasReferralToday;
    }).length;
  }, [topThree, detailsMap, todayIso]);

  const homeVisitList = useMemo(() => {
    return filterAndSortHomeVisits(evaluatedChildren, { tierFilter: "ALL" });
  }, [evaluatedChildren]);

  const homeVisitCounts = useMemo(
    () => getHomeVisitCounts(homeVisitList),
    [homeVisitList],
  );

  const filteredHomeVisits = useMemo(() => {
    return filterAndSortHomeVisits(homeVisitList, { tierFilter: homeVisitFilter });
  }, [homeVisitList, homeVisitFilter]);

  const plannedRoute = useMemo(() => {
    if (!routeEnabled || !routeOpen || homeVisitList.length === 0) return null;
    const households = {};
    for (const det of Object.values(detailsMap || {})) {
      if (det?.household?.household_id) households[det.household.household_id] = det.household;
    }
    return planHomeVisitRoute({
      items: homeVisitList,
      households,
    });
  }, [routeEnabled, routeOpen, homeVisitList, detailsMap]);

  const centreList = useMemo(() => {
    return evaluatedChildren
      .filter((item) => item.risk.ageMode === "CENTRE")
      .sort((a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier]);
  }, [evaluatedChildren]);

  const filteredAll = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...evaluatedChildren]
      .filter((item) => {
        if (allFilter !== "ALL" && normalizeTier(item.risk.tier) !== allFilter) return false;
        if (!q) return true;
        const nameHi = (item.child.name_hi || "").toLowerCase();
        const nameEn = (item.child.name || "").toLowerCase();
        return nameHi.includes(q) || nameEn.includes(q);
      })
      .sort(
        (a, b) =>
          TIER_ORDER[normalizeTier(a.risk.tier)] - TIER_ORDER[normalizeTier(b.risk.tier)],
      );
  }, [evaluatedChildren, allFilter, searchQuery]);

  function getMissedMealDays(childId) {
    const att = detailsMap[childId]?.attendance || [];
    return att.filter((a) => a.present === false || a.hcm_taken === false).length;
  }

  function toggleAbsent(childId) {
    if (readOnly) return;
    setAbsentIds((prev) => {
      const next = new Set(prev);
      if (next.has(childId)) next.delete(childId);
      else next.add(childId);
      return next;
    });
    setRollSavedMsg("");
  }

  function setChildActivity(childId, nextState) {
    if (readOnly) return;
    setActivityByChild((prev) => ({ ...prev, [childId]: nextState }));
    setRollSavedMsg("");
  }

  async function handleUndoLethargy(childId) {
    if (readOnly) return;
    setChildActivity(childId, "ACTIVE");
    const today = todayIso;
    const nowIso = new Date().toISOString();
    const existing = await db.attendance.get([childId, today]);
    if (existing) {
      const updated = {
        ...existing,
        lethargic: false,
        updated_at: nowIso,
        version: (existing.version || 1) + 1,
      };
      await db.attendance.put(updated);
      await db.sync_queue.put({
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "attendance",
        record_id: updated.attendance_id,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        client_uuid: updated.client_uuid,
        updated_at: nowIso,
        version: updated.version,
        deleted_at: null,
        payload: updated,
      });
    }
    const openDangerActions = (await db.actions.where("child_id").equals(childId).toArray()).filter(
      (a) => !a.deleted_at && a.trigger === "DANGER_SIGN" && a.status === "OPEN",
    );
    for (const act of openDangerActions) {
      const resolved = {
        ...act,
        status: "RE_MEASURED",
        resolved_at: nowIso,
        updated_at: nowIso,
        version: (act.version || 1) + 1,
      };
      await db.actions.put(resolved);
      await db.sync_queue.put({
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "actions",
        record_id: resolved.action_id,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        client_uuid: resolved.client_uuid,
        updated_at: nowIso,
        version: resolved.version,
        deleted_at: null,
        payload: resolved,
      });
    }
    if (typeof navigator !== "undefined" && navigator.onLine) {
      try {
        const wId = wardInfo?.ward_id || session?.wardId || "ward_3";
        const token = await getAuthToken(session || { scope: "AWW", wardId: wId });
        await fetch(apiUrl("/api/v1/attendance/activity"), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            child_id: childId,
            date: today,
            present: true,
            hcm_taken: true,
            activity_state: "ACTIVE",
            lethargic: false,
          }),
        });
      } catch {
        // Offline-first
      }
    }
    setDangerPromptMsg("");
    if (onRefresh) await onRefresh();
  }

  async function handleSaveRollCall() {
    if (readOnly || !centreList.length) return;
    setRollSaving(true);
    setRollSavedMsg("");
    try {
      const today = todayIso;
      const nowIso = new Date().toISOString();
      const baseMs = Date.parse(`${today}T00:00:00Z`);
      const tomorrow = new Date(
        (Number.isFinite(baseMs) ? baseMs : Date.now()) + 86400000,
      )
        .toISOString()
        .slice(0, 10);
      const wardId = wardInfo?.ward_id || session?.wardId || centreList[0].child.ward_id;
      const syncRows = [];
      const alertRows = [];
      const actionRows = [];
      const activityPosts = [];

      const existingActions = await db.actions.where("status").equals("OPEN").toArray();
      const openHcmChildren = new Set(
        existingActions.filter((a) => a.trigger === "HCM_DROPOFF").map((a) => a.child_id),
      );
      const openDangerChildren = new Set(
        existingActions.filter((a) => a.trigger === "DANGER_SIGN").map((a) => a.child_id),
      );

      let triggeredDangerCount = 0;
      let gentleLethargyCount = 0;
      const attendanceRows = centreList.map(({ child }) => {
        const isAbsent = absentIds.has(child.child_id);
        const actState = activityByChild[child.child_id] || "ACTIVE";
        const isLethargic = !isAbsent && lethargyEnabled && actState === "LETHARGIC";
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
          lethargic: isLethargic,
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

        if (lethargyEnabled && !isAbsent && (isLethargic || actState === "LESS_ACTIVE")) {
          activityPosts.push({
            child_id: child.child_id,
            date: today,
            present: true,
            hcm_taken: true,
            activity_state: actState,
            lethargic: isLethargic,
            client_uuid: meta.client_uuid,
          });
        }

        if (isLethargic) {
          const detail = detailsMap[child.child_id] || {};
          const nextAtt = [...(detail.attendance || []).filter((a) => a.date !== today), row];
          const reScored = evaluateChildRisk({
            child,
            household: detail.household || null,
            measurements: detail.measurements || [],
            thr: detail.thr || [],
            illness: detail.illness || [],
            immunisation: detail.immunisation || [],
            attendance: nextAtt,
            asof: today,
          });
          if (reScored.l2Flags.includes("DANGER_SIGN")) {
            triggeredDangerCount += 1;
            if (!openDangerChildren.has(child.child_id)) {
              const actMeta = buildSyncMeta({ updated_at: nowIso });
              const actRow = {
                action_id: createId(ID_PREFIXES.actions),
                child_id: child.child_id,
                ward_id: wardId,
                created: nowIso,
                trigger: "DANGER_SIGN",
                tier: reScored.tier,
                action_code: reScored.action?.action_code || `ACT_${reScored.ageBand}_${reScored.tier}_DANGER_SIGN`,
                due: today,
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
          } else {
            gentleLethargyCount += 1;
          }
        }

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

      if (activityPosts.length > 0 && typeof navigator !== "undefined" && navigator.onLine) {
        try {
          const token = await getAuthToken(session || { scope: "AWW", wardId });
          await Promise.all(
            activityPosts.map((payload) =>
              fetch(apiUrl("/api/v1/attendance/activity"), {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify(payload),
              }),
            ),
          );
        } catch {
          // Offline-first: queued in Dexie
        }
      }

      if (triggeredDangerCount > 0) {
        setDangerPromptMsg(
          tr(
            `${triggeredDangerCount} सुस्त बच्चे में खतरे का संकेत — बच्चे को आज ही ANM/PHC में दिखाएं।`,
            `${triggeredDangerCount} lethargic child with danger sign — refer to ANM/PHC today.`,
          ),
        );
      } else {
        setDangerPromptMsg("");
      }

      const alertSuffix =
        alertRows.length > 0
          ? tr(
              ` · ${alertRows.length} बच्चों के लिए कल सुबह गृह भेंट अलर्ट बना`,
              ` · ${alertRows.length} home-visit alert(s) scheduled for tomorrow`,
            )
          : "";
      const gentleSuffix =
        gentleLethargyCount > 0
          ? tr(
              ` · ${gentleLethargyCount} सुस्त बच्चे को कल फिर देखें`,
              ` · Re-check ${gentleLethargyCount} lethargic child(ren) tomorrow`,
            )
          : "";
      setRollSavedMsg(
        tr(
          `शाबाश! उपस्थिति सहेजी गई (${centreList.length - absentIds.size} उपस्थित, ${absentIds.size} अनुपस्थित)${alertSuffix}${gentleSuffix}`,
          `Saved! Attendance recorded (${centreList.length - absentIds.size} present, ${absentIds.size} absent)${alertSuffix}${gentleSuffix}`,
        ),
      );
      await onRefresh();
    } catch (err) {
      console.error("Failed to save roll call:", err);
      setRollSavedMsg(
        tr(
          "उपस्थिति सहेजने में समस्या आई। कृपया फिर कोशिश करें।",
          "Could not save attendance. Please try again.",
        ),
      );
    } finally {
      setRollSaving(false);
    }
  }

  async function handleSubmitSupplyReport(e) {
    e.preventDefault();
    if (readOnly) return;
    const nowIso = new Date().toISOString();
    const monthStr = nowIso.slice(0, 7);
    const reportId = createId(ID_PREFIXES.supply_reports);
    const meta = buildSyncMeta({ updated_at: nowIso });
    const wId = wardInfo?.ward_id || session?.wardId || "ward_3";
    const row = {
      report_id: reportId,
      ward_id: wId,
      month: monthStr,
      kind: supplyKind,
      note: supplyNote.trim() || null,
      reported_by: session?.userId || `usr_aww_${String(wId).replace("ward_", "")}`,
      reported_at: nowIso,
      status: "OPEN",
      ...meta,
    };
    await db.supply_reports.put(row);
    await db.sync_queue.put({
      queue_id: createId(ID_PREFIXES.sync_queue),
      table: "supply_reports",
      record_id: reportId,
      operation: "INSERT",
      status: "PENDING",
      created_at: nowIso,
      ...meta,
      payload: row,
    });
    if (typeof navigator !== "undefined" && navigator.onLine) {
      try {
        const token = await getAuthToken(session || { scope: "AWW", wardId: wId });
        await fetch(apiUrl("/api/v1/supply/report"), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            ward_id: wId,
            month: monthStr,
            kind: supplyKind,
            note: supplyNote.trim() || null,
            client_uuid: row.client_uuid,
          }),
        });
      } catch {
        // Offline-first: queued in Dexie
      }
    }
    setSupplyNote("");
    setSupplyOpen(false);
    setSupplyStatusMsg(tr("राशन रिपोर्ट सहेजी गई ✓", "Supply report saved ✓"));
    setTimeout(() => setSupplyStatusMsg(""), 3000);
  }

  // TODAY SCREEN ("आज")
  if (tab === "QUEUE") {
    const hero = topThree[0];
    const rest = topThree.slice(1, 3);

    return (
      <section className="stack" aria-labelledby="today-title">
        <div>
          <p className="muted">
            {tr("नमस्ते", "Namaste")} · {todayDisplay}
          </p>
          <div className="row-between" style={{ marginTop: "2px" }}>
            <h1 id="today-title" className="page-title">
              {tr("आज के 3 काम", "Today's Top 3 Actions")}
            </h1>
            <span className="muted">
              {tr(
                `${topDoneCount}/${topThree.length} पूरे`,
                `${topDoneCount}/${topThree.length} done`,
              )}
            </span>
          </div>
          {readinessEnabled && myReadiness && (
            <div style={{ marginTop: "6px" }}>
              <span
                className={
                  myReadiness.readiness_status === "FIELD_READY"
                    ? "tier-inline tier-inline-GREEN"
                    : "tier-inline tier-inline-YELLOW"
                }
              >
                {lang === "en" ? myReadiness.encouragement_en : myReadiness.encouragement_hi}
              </span>
            </div>
          )}
        </div>

        {hero ? (
          <article className={`hero-card hero-accent-${hero.risk.tier}`}>
            <div className="row-between">
              <TierIndicator tier={hero.risk.tier} forcePill />
              <ForecastChip risk={hero.risk} tr={tr} compact={false} />
            </div>
            <div>
              <h2 style={{ fontSize: "22px" }}>{pickName(hero.child)}</h2>
              <p className="muted">
                {hero.risk.ageMonths} {tr("माह", "mo")} ·{" "}
                {hero.child.sex === "F" ? tr("बालिका", "Girl") : tr("बालक", "Boy")}
              </p>
            </div>
            <p className="reason-text reason-clamp">
              {cleanDisplayReason(
                lang === "en" ? hero.risk.reasonEn : hero.risk.reasonHi,
                lang,
              )}
            </p>
            {hero.risk.singleLethargyReminder && (
              <span className="info-pill" style={{ alignSelf: "flex-start" }}>
                {tr("😴 सुस्त (1 दिन) · कल फिर देखें", "😴 Lethargic (1d) · Re-check tomorrow")}
              </span>
            )}
            <button
              type="button"
              className="primary-btn"
              disabled={readOnly}
              onClick={() => {
                if (readOnly) return;
                if ((hero.risk.action?.requires_referral || hero.risk.tier === "RED") && onOpenReferral) {
                  onOpenReferral(hero.child.child_id);
                } else {
                  onOpenMeasure(hero.child.child_id);
                }
              }}
            >
              {getHeroActionLabel(hero.risk, tr)}
            </button>
            <button
              type="button"
              className="text-link-btn"
              onClick={() => onSelectChild(hero.child.child_id)}
            >
              {tr("पूरा विवरण", "Full Timeline")}
            </button>
          </article>
        ) : (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
            <p className="reason-text" style={{ fontWeight: 600 }}>
              {tr("शाबाश! आज के सभी काम पूरे हो गए", "Great job! All actions for today are complete")}
            </p>
          </div>
        )}

        {rest.length > 0 && (
          <div className="grouped-list">
            {rest.map(({ child, risk }) => {
              const displayName = pickName(child);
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
                      {cleanDisplayReason(lang === "en" ? risk.reasonEn : risk.reasonHi, lang)}
                    </span>
                  </span>
                  <ForecastChip risk={risk} tr={tr} />
                  <ChevronRight size={20} color="#6B726E" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}

        {isFeatureEnabled("vhsnd") && onStartVhsnd && (
          <button
            type="button"
            className="secondary-btn"
            onClick={onStartVhsnd}
            style={{ width: "100%" }}
          >
            {tr("VHSND दिवस शुरू करें (बैच वजन)", "Start VHSND Batch Weighing")}
          </button>
        )}

        {poochhiyeEnabled && (
          <button
            type="button"
            className="secondary-btn"
            onClick={() => setPoochhiyeOpen(true)}
            style={{ width: "100%", borderColor: "var(--brand-primary)", color: "var(--brand-primary)", fontWeight: 700 }}
          >
            {tr("पूछिए — पोषण गाइडबुक (IYCF Q&A)", "Ask Poochhiye — Grounded Guidebook")}
          </button>
        )}

        {thrViewEnabled && !readOnly && (
          <div className="stack" style={{ gap: "8px" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setSupplyOpen((o) => !o)}
              style={{ width: "100%" }}
            >
              {tr("राशन स्टॉकआउट / कमी रिपोर्ट करें", "Report THR Stockout / Shortage")}
            </button>
            {supplyStatusMsg && <p className="muted">{supplyStatusMsg}</p>}
            {supplyOpen && (
              <form className="card stack" onSubmit={handleSubmitSupplyReport}>
                <label className="field">
                  <span>{tr("रिपोर्ट प्रकार", "Report Type")}</span>
                  <select value={supplyKind} onChange={(e) => setSupplyKind(e.target.value)} aria-label={tr("प्रकार", "Kind")}>
                    <option value="STOCKOUT">{tr("स्टॉक समाप्त (Stockout)", "Stockout")}</option>
                    <option value="SHORT_QUANTITY">{tr("कम मात्रा प्राप्त", "Short Quantity")}</option>
                    <option value="LATE_DELIVERY">{tr("देरी से आपूर्ति", "Late Delivery")}</option>
                  </select>
                </label>
                <input
                  type="text"
                  className="plain-input"
                  value={supplyNote}
                  onChange={(e) => setSupplyNote(e.target.value)}
                  placeholder={tr("टिप्पणी (वैकल्पिक)", "Optional note")}
                />
                <button type="submit" className="primary-btn">
                  {tr("रिपोर्ट भेजें ✓", "Submit Report ✓")}
                </button>
              </form>
            )}
          </div>
        )}

        <button
          type="button"
          className="quiet-link-btn"
          onClick={() => setTab("ALL")}
        >
          {tr(`सभी बच्चे देखें (${evaluatedChildren.length})`, `View All Children (${evaluatedChildren.length})`)}
        </button>

        <PoochhiyeModal
          open={poochhiyeOpen}
          session={session}
          onClose={() => setPoochhiyeOpen(false)}
        />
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
            {tr("केंद्र उपस्थिति", "Centre Roll-Call")}
          </h1>
          <p className="muted" style={{ fontWeight: 600, color: "var(--text-high-contrast)" }}>
            {presentCount} {tr("उपस्थित", "Present")} · {absentIds.size} {tr("अनुपस्थित", "Absent")}
          </p>
        </div>

        {rollSavedMsg && (
          <div className="card" style={{ background: "var(--brand-tint)" }}>
            <p className="reason-text" style={{ color: "var(--brand-primary)", fontWeight: 600 }}>
              {rollSavedMsg}
            </p>
          </div>
        )}

        {dangerPromptMsg && (
          <div className="action-box" role="alert" style={{ borderColor: "var(--tier-red)" }}>
            <strong style={{ color: "var(--tier-red)" }}>{dangerPromptMsg}</strong>
          </div>
        )}

        <div className="chip-grid">
          {centreList.map(({ child }) => {
            const isAbsent = absentIds.has(child.child_id);
            const missedDays = getMissedMealDays(child.child_id);
            const actState = activityByChild[child.child_id] || "ACTIVE";
            return (
              <div key={child.child_id} className={`name-chip ${isAbsent ? "is-absent" : ""}`}>
                <button
                  type="button"
                  style={{ background: "none", border: 0, padding: 0, textAlign: "left", width: "100%", cursor: "pointer" }}
                  onClick={() => toggleAbsent(child.child_id)}
                >
                  <strong style={{ fontSize: "16px", lineHeight: 1.25 }}>
                    {pickName(child)}
                  </strong>
                  <span className="chip-status">
                    {isAbsent ? (
                      <>
                        <X size={14} aria-hidden="true" />
                        <span>{tr("अनुपस्थित", "Absent")}</span>
                      </>
                    ) : (
                      <>
                        <Check size={14} aria-hidden="true" />
                        <span>{tr("उपस्थित", "Present")}</span>
                      </>
                    )}
                  </span>
                </button>
                {!isAbsent && lethargyEnabled && (
                  <div className="stack" style={{ marginTop: "6px", gap: "4px" }}>
                    <div className="pill-row" style={{ gap: "4px", flexWrap: "wrap" }}>
                      {[
                        { code: "ACTIVE", label: tr("😊 सक्रिय", "😊 Active") },
                        { code: "LESS_ACTIVE", label: tr("😐 कम सक्रिय", "😐 Less active") },
                        { code: "LETHARGIC", label: tr("😴 सुस्त", "😴 Lethargic") },
                        { code: "SLEEPING", label: tr("सो रहा था", "Was sleeping") },
                      ].map((opt) => (
                        <button
                          key={opt.code}
                          type="button"
                          aria-pressed={actState === opt.code}
                          className={`seg-btn ${actState === opt.code ? "active" : ""}`}
                          style={{ padding: "4px 8px", fontSize: "12px" }}
                          onClick={() => setChildActivity(child.child_id, opt.code)}
                        >
                          {opt.label}
                        </button>
                      ))}
                      {actState === "LETHARGIC" && (
                        <button
                          type="button"
                          className="text-link-btn"
                          style={{ fontSize: "12px", padding: "2px 4px" }}
                          onClick={() => handleUndoLethargy(child.child_id)}
                        >
                          {tr("पूर्ववत", "Undo")}
                        </button>
                      )}
                    </div>
                    {actState === "SLEEPING" && (
                      <span className="muted" style={{ fontSize: "11px" }}>
                        {tr("कोई चिह्न नहीं — बाद में दोबारा देखें", "No flag recorded — re-check later")}
                      </span>
                    )}
                  </div>
                )}
                {missedDays >= 4 && (
                  <span className="missed-tag">
                    {missedDays} {tr("दिन गायब", "days missed")}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <div className="sticky-bar sticky-bar-above-nav">
          <button
            type="button"
            className="primary-btn"
            onClick={handleSaveRollCall}
            disabled={readOnly || rollSaving || centreList.length === 0}
          >
            {rollSaving
              ? tr("सहेजा जा रहा है...", "Saving...")
              : tr(
                  `उपस्थिति सहेजें (${absentIds.size} अनुपस्थित)`,
                  `Save Attendance (${absentIds.size} absent)`,
                )}
          </button>
        </div>
      </section>
    );
  }

  // HOME VISIT ("गृह भ्रमण (0-3 वर्ष)")
  if (tab === "HOME_VISIT") {
    return (
      <section className="stack" aria-labelledby="home-visit-title">
        <div className="row-between">
          <h1 id="home-visit-title" className="page-title">
            {tr("गृह भ्रमण (0-3 वर्ष)", "Home Visits (0–3 yrs)")}
          </h1>
          {routeEnabled && homeVisitList.length > 0 && (
            <button
              type="button"
              className="secondary-btn"
              style={{ width: "auto", padding: "6px 12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
              onClick={() => setRouteOpen((r) => !r)}
            >
              <Navigation size={15} aria-hidden="true" />
              <span>{routeOpen ? tr("क्रम छिपाएं", "Hide Route") : tr("पैदल मार्ग क्रम (F16)", "Plan Route (F16)")}</span>
            </button>
          )}
        </div>

        {plannedRoute && (
          <div className="card stack" style={{ background: "#FAF8F5" }}>
            <div className="row-between">
              <strong>{tr("अनुशंसित गृह भ्रमण मार्ग (RED पहले)", "Suggested Visit Order (RED First)")}</strong>
              <span className="muted" style={{ fontSize: "12px" }}>
                {plannedRoute.usedPins
                  ? tr(`~${plannedRoute.totalDistanceKm} किमी · ~${plannedRoute.estWalkMinutes} मिनट`, `~${plannedRoute.totalDistanceKm} km · ~${plannedRoute.estWalkMinutes} min walk`)
                  : tr("प्राथमिकता क्रम (GPS पिन प्रतीक्षित)", "Priority queue order (no GPS pins)")}
              </span>
            </div>
            <div className="timeline-list">
              {plannedRoute.stops.map((s) => (
                <button
                  key={s.item.child.child_id}
                  type="button"
                  className="timeline-row row-between"
                  style={{ width: "100%", textAlign: "left" }}
                  onClick={() => onSelectChild(s.item.child.child_id)}
                >
                  <span>
                    <strong>#{s.order} {pickName(s.item.child)}</strong>{" "}
                    {s.approxKmFromPrev != null && (
                      <span className="muted" style={{ fontSize: "12px" }}>· ~{s.approxKmFromPrev} km</span>
                    )}
                  </span>
                  <TierIndicator tier={s.item.risk.tier} />
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="segmented-bar" role="tablist" aria-label={tr("गृह भ्रमण स्थिति फ़िल्टर", "Home visit level filter")}>
          {[
            { id: "ALL", label: tr(`सभी (${homeVisitCounts.ALL})`, `All (${homeVisitCounts.ALL})`) },
            { id: "RED", label: tr(`तुरंत (${homeVisitCounts.RED})`, `Urgent (${homeVisitCounts.RED})`) },
            { id: "YELLOW", label: tr(`ध्यान दें (${homeVisitCounts.YELLOW})`, `Watch (${homeVisitCounts.YELLOW})`) },
            { id: "GREEN", label: tr(`ठीक है (${homeVisitCounts.GREEN})`, `Healthy (${homeVisitCounts.GREEN})`) },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={homeVisitFilter === f.id}
              className={`seg-btn ${homeVisitFilter === f.id ? "active" : ""}`}
              onClick={() => setHomeVisitFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        {filteredHomeVisits.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
            <p className="reason-text">
              {homeVisitList.length === 0
                ? tr("अभी कोई गृह भ्रमण बाकी नहीं है।", "No home visits pending right now.")
                : tr("इस श्रेणी में कोई गृह भ्रमण नहीं है।", "No home visits in this level.")}
            </p>
          </div>
        ) : (
          <div className="grouped-list">
            {filteredHomeVisits.map(({ child, risk }) => (
              <button
                key={child.child_id}
                type="button"
                className="grouped-row"
                onClick={() => onSelectChild(child.child_id)}
              >
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="row-between">
                    <strong style={{ fontSize: "18px" }}>{pickName(child)}</strong>
                    <span className="pill-row" style={{ gap: "6px" }}>
                      <ForecastChip risk={risk} tr={tr} />
                      <TierIndicator tier={risk.tier} />
                    </span>
                  </span>
                  <span className="row-between" style={{ marginTop: "4px" }}>
                    <span className="muted reason-clamp-2" style={{ flex: 1 }}>
                      {cleanDisplayReason(lang === "en" ? risk.reasonEn : risk.reasonHi, lang)}
                    </span>
                    <WeightTrend latestMeas={risk.latestMeas} prevMeas={risk.prevMeas} />
                  </span>
                </span>
                <ChevronRight size={20} color="#6B726E" aria-hidden="true" />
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
          {tr(`सभी बच्चे (${evaluatedChildren.length})`, `All Children (${evaluatedChildren.length})`)}
        </h1>
        <button type="button" className="text-link-btn" onClick={() => setTab("QUEUE")}>
          {tr("आज पर वापस", "Back to Today")}
        </button>
      </div>

      <div className="stack">
        <input
          type="search"
          className="plain-input"
          placeholder={tr("बच्चे का नाम खोजें...", "Search child name...")}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label={tr("बच्चे का नाम खोजें", "Search child name")}
        />
        <div className="segmented-bar" role="tablist" aria-label={tr("स्थिति फ़िल्टर", "Status filter")}>
          {[
            { id: "ALL", label: tr("सभी", "All") },
            { id: "RED", label: tr("तुरंत", "Urgent") },
            { id: "YELLOW", label: tr("ध्यान दें", "Watch") },
            { id: "GREEN", label: tr("ठीक है", "Healthy") },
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
          <p className="reason-text">{tr("कोई बच्चा नहीं मिला।", "No children found.")}</p>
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
                  <strong style={{ fontSize: "18px" }}>{pickName(child)}</strong>
                  <span className="pill-row" style={{ gap: "6px" }}>
                    <ForecastChip risk={risk} tr={tr} />
                    <TierIndicator tier={risk.tier} />
                  </span>
                </span>
                <span className="muted reason-clamp-2" style={{ marginTop: "2px" }}>
                  {risk.ageMonths} {tr("माह", "mo")} ·{" "}
                  {cleanDisplayReason(lang === "en" ? risk.reasonEn : risk.reasonHi, lang)}
                  {risk.singleLethargyReminder && (
                    <span> · {tr("कल फिर देखें", "Re-check tomorrow")}</span>
                  )}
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
