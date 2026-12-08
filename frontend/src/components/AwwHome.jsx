import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Home,
  Minus,
  Navigation,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  UserPlus,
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
import { filterAndSortLactatingMothers, SEED_LACTATING_MOTHERS } from "../lib/lactatingMothers.js";
import { filterAndSortPregnantWomen, SEED_PREGNANT_WOMEN } from "../lib/pregnantWomen.js";
import { evaluateChildRisk, TIER_ORDER } from "../lib/riskEngine.js";
import { planHomeVisitRoute } from "../lib/stretchFeatures.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import PoochhiyeModal from "./PoochhiyeModal.jsx";
import FollowupAgent from "./FollowupAgent.jsx";
import { getChildAvatarSrc } from "../lib/avatarHelper.js";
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
  maternalBeneficiaries = [],
  detailsMap = {},
  wardInfo,
  session = null,
  asof = "2026-10-15",
  readOnly = false,
  activeTab,
  onTabChange,
  onSelectChild,
  onSelectMaternal = null,
  pregnantWomen = SEED_PREGNANT_WOMEN,
  onSelectPregnantWoman = null,
  lactatingMothers = SEED_LACTATING_MOTHERS,
  onSelectLactatingMother = null,
  onOpenMeasure,
  onOpenReferral = null,
  onStartVhsnd = null,
  onRefresh,
  navState = null,
  onNavStateChange = null,
}) {
  const { lang, tr, pickName } = useLang();
  const [localTab, setLocalTab] = useState("QUEUE");
  const tab = activeTab ?? localTab;
  const setTab = onTabChange ?? setLocalTab;
  const [localSelectedCategory, setLocalSelectedCategory] = useState(null);
  const [localAllFilter, setLocalAllFilter] = useState("ALL");
  const [localHomeVisitFilter, setLocalHomeVisitFilter] = useState("ALL");
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [registerBanner, setRegisterBanner] = useState(false);

  const selectedCategory = navState ? navState.selectedCategory : localSelectedCategory;
  const allFilter = navState ? navState.allFilter : localAllFilter;
  const homeVisitFilter = navState ? navState.homeVisitFilter : localHomeVisitFilter;
  const searchQuery = navState ? navState.searchQuery : localSearchQuery;

  const updateNavField = (field, val) => {
    if (onNavStateChange) {
      onNavStateChange((prev) => ({
        ...prev,
        [field]: typeof val === "function" ? val(prev[field]) : val,
      }));
    } else if (field === "selectedCategory") {
      setLocalSelectedCategory(val);
    } else if (field === "allFilter") {
      setLocalAllFilter(val);
    } else if (field === "homeVisitFilter") {
      setLocalHomeVisitFilter(val);
    } else if (field === "searchQuery") {
      setLocalSearchQuery(val);
    }
  };
  const setSelectedCategory = (v) => updateNavField("selectedCategory", v);
  const setAllFilter = (v) => updateNavField("allFilter", v);
  const setHomeVisitFilter = (v) => updateNavField("homeVisitFilter", v);
  const setSearchQuery = (v) => updateNavField("searchQuery", v);

  const readinessEnabled = isFeatureEnabled("readiness");
  const thrViewEnabled = isFeatureEnabled("thr_view");
  const lethargyEnabled = isFeatureEnabled("lethargy");
  const poochhiyeEnabled = isFeatureEnabled("poochhiye");
  const routeEnabled = isFeatureEnabled("route", false);
  const [routeOpen, setRouteOpen] = useState(false);
  const [poochhiyeOpen, setPoochhiyeOpen] = useState(false);
  const [followupOpen, setFollowupOpen] = useState(false);
  const [myReadiness, setMyReadiness] = useState(null);
  const [activityByChild, setActivityByChild] = useState({});
  const [dangerPromptMsg, setDangerPromptMsg] = useState("");
  const [supplyOpen, setSupplyOpen] = useState(false);
  const [supplyKind, setSupplyKind] = useState("STOCKOUT");
  const [supplyNote, setSupplyNote] = useState("");
  const [supplyStatusMsg, setSupplyStatusMsg] = useState("");
  const [absentIds, setAbsentIds] = useState(() => new Set());
  const [rollSaving, setRollSaving] = useState(false);
  const [rollSavedMsg, setRollSavedMsg] = useState("");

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
    const items = filterAndSortHomeVisits(evaluatedChildren, { tierFilter: "ALL" });
    if (!isFeatureEnabled("gps", true) || items.length < 2) return items;
    const pins = items.map(({ child }) => detailsMap?.[child.child_id]?.household).filter(Boolean);
    const origin = pins.find((pin) => Number.isFinite(pin.lat) && Number.isFinite(pin.lng));
    if (!origin) return items;
    const households = Object.fromEntries(pins.map((pin) => [pin.household_id, pin]));
    return planHomeVisitRoute({ items, households, startPin: origin, maxVisits: items.length }).stops.map((stop) => stop.item);
  }, [evaluatedChildren, detailsMap]);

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

  const unifiedBeneficiaries = useMemo(() => {
    const maternalItems = (maternalBeneficiaries || []).map((m) => ({
      id: m.id,
      beneficiary_type: "MATERNAL",
      category: m.category,
      tier: normalizeTier(m.tier),
      name: m.name,
      name_hi: m.name_hi,
      stageLabel:
        lang === "en"
          ? m.gestation_or_postpartum_label
          : m.gestation_or_postpartum_label_hi || m.gestation_or_postpartum_label,
      reasonEn: m.reason_en,
      reasonHi: m.reason_hi,
      avatarSrc:
        m.category === "PREGNANT_WOMAN"
          ? "/illustrations/pregnant-woman.png"
          : "/illustrations/mother-infant.png",
      maternal: m,
    }));

    const childItems = evaluatedChildren.map(({ child, risk }) => ({
      id: child.child_id,
      beneficiary_type: "CHILD",
      sex: child.sex,
      ageMonths: risk.ageMonths,
      tier: normalizeTier(risk.tier),
      name: child.name,
      name_hi: child.name_hi,
      child,
      risk,
      avatarSrc: getChildAvatarSrc(child, risk.ageMonths),
    }));

    return [...maternalItems, ...childItems];
  }, [maternalBeneficiaries, evaluatedChildren, lang]);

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
        {/* AWW Home Plum Bento Grid */}
        <div
          className="rounded-3xl p-5 md:p-6 text-white shadow-lg"
          style={{ background: "linear-gradient(135deg, #5E3A73 0%, #7C5295 100%)" }}
        >
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <span className="w-11 h-11 rounded-full bg-white text-[#5E3A73] font-bold text-sm flex items-center justify-center shrink-0">
                SB
              </span>
              <div>
                <p className="text-xs text-white/80 m-0">{tr("नमस्कार", "Namaskar")} · {todayDisplay}</p>
                <strong className="text-base text-white">
                  {wardInfo ? pickName(wardInfo) : tr("वार्ड 3", "Ward 3")}
                </strong>
              </div>
            </div>
            {readinessEnabled && myReadiness && (
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-white/15 border border-white/25 text-white">
                {lang === "en" ? myReadiness.encouragement_en : myReadiness.encouragement_hi}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => setTab("ALL")}
              className="text-left rounded-2xl p-5 bg-white/15 hover:bg-white/20 border border-white/25 text-white transition min-h-[175px] md:min-h-[195px] relative overflow-hidden flex flex-col justify-between cursor-pointer"
            >
              <span className="nk-corner-petal nk-corner-petal-plum" aria-hidden="true" />
              <img
                src="/illustrations/aww-login.png"
                alt=""
                className="absolute bottom-0 right-2 h-32 md:h-40 max-h-[88%] w-auto max-w-[42%] object-contain object-bottom pointer-events-none z-[1] [mask-image:linear-gradient(to_left,black_70%,transparent_100%)]"
              />
              <div className="relative z-10 max-w-[56%]">
                <strong className="text-lg font-bold block">{tr("लाभार्थी", "Beneficiaries")}</strong>
                <span className="text-xs md:text-sm text-white/85 block mt-1.5 leading-relaxed">
                  {tr("केंद्र के सभी लाभार्थियों की सूची", "List of all beneficiaries in your AWC")}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setTab("CENTRE")}
              className="text-left rounded-2xl p-5 bg-white/15 hover:bg-white/20 border border-white/25 text-white transition min-h-[175px] md:min-h-[195px] relative overflow-hidden flex flex-col justify-between cursor-pointer"
            >
              <span className="nk-corner-petal nk-corner-petal-plum" aria-hidden="true" />
              <img
                src="/illustrations/growth-tracking.png"
                alt=""
                className="absolute bottom-0 right-2 h-32 md:h-40 max-h-[88%] w-auto max-w-[42%] object-contain object-bottom pointer-events-none z-[1]"
              />
              <div className="relative z-10 max-w-[56%]">
                <strong className="text-lg font-bold block">{tr("दैनिक ट्रैकिंग", "Daily Tracking")}</strong>
                <span className="text-xs md:text-sm text-white/85 block mt-1.5 leading-relaxed">
                  {tr("दैनिक वृद्धि व उपस्थिति दर्ज करें", "Perform your daily growth & attendance activity")}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setTab("HOME_VISIT")}
              className="text-left rounded-2xl p-5 bg-white/15 hover:bg-white/20 border border-white/25 text-white transition min-h-[175px] md:min-h-[195px] relative overflow-hidden flex flex-col justify-between cursor-pointer"
            >
              <span className="nk-corner-petal nk-corner-petal-plum" aria-hidden="true" />
              <img
                src="/illustrations/home-visit.png"
                alt=""
                className="absolute bottom-0 right-2 h-32 md:h-40 max-h-[88%] w-auto max-w-[42%] object-contain object-bottom pointer-events-none z-[1] [mask-image:linear-gradient(to_left,black_70%,transparent_100%)]"
              />
              <div className="relative z-10 max-w-[56%]">
                <strong className="text-lg font-bold block">{tr("गृह भेंट", "Home Visits")}</strong>
                <span className="text-xs md:text-sm text-white/85 block mt-1.5 leading-relaxed">
                  {tr("आज की गृह भेंट योजना बनाएं", "Plan your home visits today")}
                </span>
              </div>
            </button>
          </div>
        </div>

        {/* Action Center */}
        <div className="card">
          <p className="eyebrow mb-3">{tr("त्वरित कार्य केंद्र", "Action Center")}</p>
          <div className="grid grid-cols-3 gap-3 text-center">
            <button
              type="button"
              onClick={() => setTab("ALL")}
              className="bg-transparent p-2 flex flex-col items-center gap-2 hover:opacity-85 cursor-pointer"
            >
              <span className="w-12 h-12 rounded-full bg-[#F3E8FA] text-[#5E3A73] border border-[#E8DDD5] flex items-center justify-center">
                <UserPlus size={20} aria-hidden="true" />
              </span>
              <span className="text-xs font-semibold text-[#2B2129]">
                {tr("लाभार्थी सूची", "Register Beneficiary")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => (isFeatureEnabled("vhsnd") && onStartVhsnd ? onStartVhsnd() : setTab("CENTRE"))}
              className="bg-transparent p-2 flex flex-col items-center gap-2 hover:opacity-85 cursor-pointer"
            >
              <span className="w-12 h-12 rounded-full bg-[#F3E8FA] text-[#5E3A73] border border-[#E8DDD5] flex items-center justify-center">
                <Activity size={20} aria-hidden="true" />
              </span>
              <span className="text-xs font-semibold text-[#2B2129]">
                {tr("वजन व वृद्धि जांच", "Verify Growth")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => (poochhiyeEnabled ? setPoochhiyeOpen(true) : onRefresh())}
              className="bg-transparent p-2 flex flex-col items-center gap-2 hover:opacity-85 cursor-pointer"
            >
              <span className="w-12 h-12 rounded-full bg-[#F3E8FA] text-[#5E3A73] border border-[#E8DDD5] flex items-center justify-center">
                <RefreshCw size={20} aria-hidden="true" />
              </span>
              <span className="text-xs font-semibold text-[#2B2129]">
                {poochhiyeEnabled ? tr("पूछिए गाइडबुक", "Ask Poochhiye") : tr("रिकॉर्ड सिंक", "Sync Records")}
              </span>
            </button>
          </div>
        </div>

        {session?.wardId && !readOnly && (
          <button type="button" className="secondary-btn" onClick={() => setFollowupOpen(true)}>
            {tr("फॉलो-अप सहायक", "Follow-up Agent")}
          </button>
        )}
        {followupOpen && session?.wardId && !readOnly && (
          <FollowupAgent session={session} asof={asof} onClose={() => setFollowupOpen(false)}
            onSelectChild={onSelectChild} onStartVhsnd={onStartVhsnd} />
        )}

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
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredHomeVisits.map(({ child, risk }) => {
              const avatarSrc = getChildAvatarSrc(child, risk.ageMonths);
              return (
                <button
                  key={child.child_id}
                  type="button"
                  className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-4 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3.5 cursor-pointer"
                  onClick={() => onSelectChild(child.child_id)}
                >
                  <span className="nk-avatar-illus" aria-hidden="true">
                    <img src={avatarSrc} alt="" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="row-between">
                      <strong className="text-[16px] text-[#2B2129]">{pickName(child)}</strong>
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
                  <span className="w-9 h-9 rounded-full bg-[#F3E8FA] text-[#5E3A73] flex items-center justify-center shrink-0">
                    <Home size={16} aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    );
  }

  // ALL CHILDREN / BENEFICIARIES ("लाभार्थी")
  const categoryDefs = [
    {
      key: "pregnant",
      title: tr("गर्भवती महिलाएँ", "PREGNANT WOMEN"),
      img: "/illustrations/pregnant-woman.png",
      badgeBg: "#D98A7C",
      predicate: (x) => x.beneficiary_type === "MATERNAL" && x.category === "PREGNANT_WOMAN",
    },
    {
      key: "lactating",
      title: tr("स्तनपान कराने वाली माताएँ", "LACTATING MOTHERS"),
      img: "/illustrations/mother-infant.png",
      badgeBg: "#5E3A73",
      predicate: (x) => x.beneficiary_type === "MATERNAL" && x.category === "LACTATING_MOTHER",
    },
    {
      key: "infant",
      title: tr("शिशु (0–6 माह)", "CHILDREN (0–6 MONTHS)"),
      img: "/illustrations/infant-0-6m.png",
      badgeBg: "#5E3A73",
      predicate: (x) => x.beneficiary_type === "CHILD" && x.ageMonths < 6,
    },
    {
      key: "toddler",
      title: tr("बच्चे (6 माह–3 वर्ष)", "CHILDREN (6 MON–3 YEARS)"),
      img: "/illustrations/child-boy.png",
      badgeBg: "#D98A7C",
      predicate: (x) => x.beneficiary_type === "CHILD" && x.ageMonths >= 6 && x.ageMonths < 36,
    },
    {
      key: "girls",
      title: tr("बालिकाएँ (3–6 वर्ष)", "3–6 YEARS GIRLS"),
      img: "/illustrations/3to6ygirl.png",
      badgeBg: "#5E3A73",
      predicate: (x) =>
        x.beneficiary_type === "CHILD" && x.ageMonths >= 36 && x.ageMonths <= 72 && x.sex === "F",
    },
    {
      key: "boys",
      title: tr("बालक (3–6 वर्ष)", "3–6 YEARS BOYS"),
      img: "/illustrations/3to6yboy.png",
      badgeBg: "#D98A7C",
      predicate: (x) =>
        x.beneficiary_type === "CHILD" && x.ageMonths >= 36 && x.ageMonths <= 72 && x.sex === "M",
    },
  ].map((cat) => {
    const items = unifiedBeneficiaries.filter(cat.predicate);
    const count =
      cat.key === "pregnant"
        ? pregnantWomen.length
        : cat.key === "lactating"
          ? lactatingMothers.length
          : items.length;
    return { ...cat, items, count };
  });

  const totalBeneficiariesCount = categoryDefs.reduce((sum, c) => sum + c.count, 0);

  const activeCategoryDef = selectedCategory
    ? categoryDefs.find((c) => c.key === selectedCategory) || null
    : null;

  const isPregnantCategory = selectedCategory === "pregnant";
  const displayedPregnantList = isPregnantCategory
    ? filterAndSortPregnantWomen(pregnantWomen, allFilter, searchQuery)
    : [];
  const isLactatingCategory = selectedCategory === "lactating";
  const displayedLactatingList = isLactatingCategory
    ? filterAndSortLactatingMothers(lactatingMothers, allFilter, searchQuery)
    : [];

  const baseListForTab = activeCategoryDef ? activeCategoryDef.items : unifiedBeneficiaries;
  const qLower = searchQuery.trim().toLowerCase();
  const displayedList = baseListForTab
    .filter((item) => {
      if (allFilter !== "ALL" && item.tier !== allFilter) return false;
      if (!qLower) return true;
      const nameHi = (item.name_hi || "").toLowerCase();
      const nameEn = (item.name || "").toLowerCase();
      return nameHi.includes(qLower) || nameEn.includes(qLower);
    })
    .sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier]);

  return (
    <section className="stack" aria-labelledby="list-title">
      {activeCategoryDef ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="text-link-btn inline-flex items-center gap-1"
              onClick={() => {
                setSelectedCategory(null);
                setRegisterBanner(false);
              }}
            >
              {tr("← लाभार्थी श्रेणियाँ", "← Back to Beneficiaries")}
            </button>
            <h1 id="list-title" className="page-title">
              {activeCategoryDef.title} (
              {isPregnantCategory
                ? displayedPregnantList.length
                : isLactatingCategory
                  ? displayedLactatingList.length
                  : displayedList.length}
              )
            </h1>
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#5E3A73] hover:bg-[#4A2C5C] text-white text-xs font-semibold px-3.5 py-2 transition cursor-pointer"
            onClick={() => setRegisterBanner((v) => !v)}
          >
            <UserPlus size={14} aria-hidden="true" />
            <span>{tr("+ नया पंजीकरण", "+ New Registration")}</span>
          </button>
        </div>
      ) : (
        <div className="row-between">
          <h1 id="list-title" className="page-title">
            {tr(`लाभार्थी एवं बच्चे (${totalBeneficiariesCount})`, `Beneficiaries & Children (${totalBeneficiariesCount})`)}
          </h1>
          <button type="button" className="text-link-btn" onClick={() => setTab("QUEUE")}>
            {tr("आज पर वापस", "Back to Today")}
          </button>
        </div>
      )}

      {registerBanner && activeCategoryDef && (
        <div className="rounded-2xl bg-[#F3E8FA] border border-[#D8B4E2] px-4 py-3 text-xs text-[#2B2129] flex items-center justify-between gap-3">
          <span>
            {tr(
              "नया लाभार्थी पंजीकरण Poshan Tracker / AWC सिंक से जुड़ता है। किसी भी बच्चे पर क्लिक कर माप या फॉलो-अप दर्ज करें।",
              "New beneficiary registration syncs via AWC Poshan registry. Tap any child card below to record growth measurements or follow-ups.",
            )}
          </span>
          <button
            type="button"
            className="text-xs font-semibold text-[#5E3A73] shrink-0 cursor-pointer"
            onClick={() => setRegisterBanner(false)}
          >
            {tr("बंद करें", "Dismiss")}
          </button>
        </div>
      )}

      {/* Beneficiaries Category Grid */}
      {!activeCategoryDef && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          {categoryDefs.map((cat) => (
            <button
              key={cat.key}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedCategory(cat.key);
                setAllFilter("ALL");
                setSearchQuery("");
                setRegisterBanner(false);
              }}
              className="text-left rounded-2xl bg-white border border-[#E8DDD5] p-5 min-h-[165px] md:min-h-[185px] shadow-xs hover:border-[#7C5295] transition relative overflow-hidden flex flex-col justify-between cursor-pointer"
            >
              <span
                className="absolute bottom-0 right-0 w-36 h-36 rounded-tl-[84px] bg-[#F3E8FA]/75 pointer-events-none"
                aria-hidden="true"
              />
              <img
                src={cat.img}
                alt=""
                className="absolute bottom-0 right-2 h-32 md:h-40 max-h-[90%] w-auto max-w-[46%] object-contain object-bottom pointer-events-none z-[1]"
              />
              <div className="relative z-10 max-w-[54%] flex flex-col gap-2 items-start">
                <span className="text-[11px] font-bold tracking-wider uppercase text-[#2B2129] leading-snug">
                  {cat.title}
                </span>
                <span
                  className="px-2.5 py-0.5 rounded-full text-xs font-bold text-white"
                  style={{ background: cat.badgeBg }}
                >
                  {cat.count}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      <div className="stack">
        <input
          type="search"
          className="plain-input"
          placeholder={
            isLactatingCategory || selectedCategory === "pregnant"
              ? tr("माँ का नाम खोजें...", "Search mother's name...")
              : tr("लाभार्थी या बच्चे का नाम खोजें...", "Search beneficiary or child name...")
          }
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label={
            isLactatingCategory || selectedCategory === "pregnant"
              ? tr("माँ का नाम खोजें", "Search mother's name")
              : tr("लाभार्थी या बच्चे का नाम खोजें", "Search beneficiary or child name")
          }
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

      {isPregnantCategory ? (
        displayedPregnantList.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
            <p className="reason-text">{tr("कोई गर्भवती महिला नहीं मिली।", "No pregnant women found.")}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {displayedPregnantList.map(({ woman, triage }) => (
              <button
                key={woman.id}
                type="button"
                className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-3.5 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3 cursor-pointer"
                onClick={() => onSelectPregnantWoman?.(woman.id)}
              >
                <span className="nk-avatar-illus" aria-hidden="true">
                  <img src="/illustrations/pregnant-woman.png" alt="" />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="row-between">
                    <strong className="text-[15.5px] text-[#2B2129] truncate">
                      {lang === "hi" && woman.name_hi ? woman.name_hi : woman.name}
                    </strong>
                    <span className="pill-row" style={{ gap: "6px" }}>
                      <TierIndicator tier={triage.tier} />
                    </span>
                  </span>
                  <span className="muted reason-clamp-2 text-xs mt-1">
                    {lang === "en" ? triage.previewEn : triage.previewHi}
                  </span>
                </span>
                <ChevronRight size={18} color="#6E626A" aria-hidden="true" />
              </button>
            ))}
          </div>
        )
      ) : isLactatingCategory ? (
        displayedLactatingList.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
            <p className="reason-text">{tr("कोई स्तनपान कराने वाली माता नहीं मिली।", "No lactating mothers found.")}</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {displayedLactatingList.map(({ mother, triage }) => (
              <button
                key={mother.id}
                type="button"
                className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-3.5 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3 cursor-pointer"
                onClick={() => onSelectLactatingMother?.(mother.id)}
              >
                <span className="nk-avatar-illus" aria-hidden="true">
                  <img src="/illustrations/mother-infant.png" alt="" />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="row-between">
                    <strong className="text-[15.5px] text-[#2B2129] truncate">
                      {lang === "hi" && mother.name_hi ? mother.name_hi : mother.name}
                    </strong>
                    <span className="pill-row" style={{ gap: "6px" }}>
                      <TierIndicator tier={triage.tier} />
                    </span>
                  </span>
                  <span className="muted reason-clamp-2 text-xs mt-1">
                    {lang === "en" ? triage.previewEn : triage.previewHi}
                  </span>
                </span>
                <ChevronRight size={18} color="#6E626A" aria-hidden="true" />
              </button>
            ))}
          </div>
        )
      ) : displayedList.length === 0 ? (
        <div className="card" style={{ textAlign: "center", padding: "32px 16px" }}>
          <p className="reason-text">{tr("कोई लाभार्थी नहीं मिला।", "No beneficiaries found.")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {displayedList.map((item) => {
            if (item.beneficiary_type === "MATERNAL") {
              return (
                <button
                  key={item.id}
                  type="button"
                  className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-3.5 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3 cursor-pointer"
                  onClick={() => onSelectMaternal?.(item.id)}
                >
                  <span className="nk-avatar-illus" aria-hidden="true">
                    <img src={item.avatarSrc} alt="" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="row-between">
                      <strong className="text-[15.5px] text-[#2B2129] truncate">
                        {lang === "hi" ? item.name_hi || item.name : item.name}
                      </strong>
                      <span className="pill-row" style={{ gap: "6px" }}>
                        <TierIndicator tier={item.tier} />
                      </span>
                    </span>
                    <span className="muted reason-clamp-2 text-xs mt-1">
                      {item.stageLabel} · {lang === "hi" ? item.reasonHi : item.reasonEn}
                    </span>
                  </span>
                  <ChevronRight size={18} color="#6E626A" aria-hidden="true" />
                </button>
              );
            }

            const { child, risk, avatarSrc } = item;
            return (
              <button
                key={child.child_id}
                type="button"
                className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-3.5 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3 cursor-pointer"
                onClick={() => onSelectChild(child.child_id)}
              >
                <span className="nk-avatar-illus" aria-hidden="true">
                  <img src={avatarSrc} alt="" />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="row-between">
                    <strong className="text-[15.5px] text-[#2B2129] truncate">{pickName(child)}</strong>
                    <span className="pill-row" style={{ gap: "6px" }}>
                      <ForecastChip risk={risk} tr={tr} />
                      <TierIndicator tier={risk.tier} />
                    </span>
                  </span>
                  <span className="muted reason-clamp-2 text-xs mt-1">
                    {risk.ageMonths} {tr("माह", "mo")} ·{" "}
                    {cleanDisplayReason(lang === "en" ? risk.reasonEn : risk.reasonHi, lang)}
                    {risk.singleLethargyReminder && (
                      <span> · {tr("कल फिर देखें", "Re-check tomorrow")}</span>
                    )}
                  </span>
                </span>
                <ChevronRight size={18} color="#6E626A" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
