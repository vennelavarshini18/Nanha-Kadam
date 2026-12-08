import { SupervisorThrPanel } from "./ThrLifecycle.jsx";
import WardIntegrityReview from "./WardIntegrityReview.jsx";
import { isNrcReferral, referralReasonLabel } from "../lib/referrals.js";
import { useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  KeyRound,
  PackageX,
  ShieldAlert,
  Users,
} from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import ClusterCopilotDrawer from "../features/supervisor/ClusterCopilotDrawer.jsx";
import { PromisesKept } from "./FieldFollowups.jsx";
import MigratedChildren from "./MigratedChildren.jsx";
import HouseholdLocationAudit from "./HouseholdLocationAudit.jsx";
import {
  buildWardEwmaHistory,
  compute3MonthThrBreakdown,
  computeLocalVisitsSummary,
  detectWardHeapingShare,
} from "../lib/ewmaCluster.js";
import { isFeatureEnabled } from "../lib/features.js";
import { useLang } from "../lib/i18n.js";
import {
  computeLocalImpactFeedback, computeLocalWorkerImpact, firstImpactSentence, IMPACT_BADGES, IMPACT_PRAISE_FALLBACK,
} from "../lib/impact.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import { getChildAvatarSrc } from "../lib/avatarHelper.js";
import { WeightCheckEvidence } from "./VhsndWeightCheck.jsx";
import WardAudit from "./WardAudit.jsx";

const WARD_LABELS_HI = {
  ward_1: "वार्ड 1",
  ward_2: "वार्ड 2",
  ward_3: "वार्ड 3",
  ward_4: "वार्ड 4",
  ward_5: "वार्ड 5",
};

const WARD_LABELS_EN = {
  ward_1: "Ward 1",
  ward_2: "Ward 2",
  ward_3: "Ward 3",
  ward_4: "Ward 4",
  ward_5: "Ward 5",
};

const REF_STATUS_LABEL = {
  COMPLETED: { hi: "समीक्षा पूरी", en: "Review completed" },
  OPEN: { hi: "पुष्टि बाकी", en: "Unconfirmed" },
  GENERATED: { hi: "पर्ची बनी", en: "Generated" },
  SENT: { hi: "भेजा गया", en: "Sent" },
  ADMITTED: { hi: "भर्ती पुष्ट", en: "Admitted" },
  DISCHARGED: { hi: "छुट्टी पूर्ण", en: "Discharged" },
};

export default function SupervisorDashboard({
  evaluatedChildren = [],
  detailsMap = {},
  referrals = [],
  facilities = [],
  thrStock = [],
  users = [],
  wards = [],
  session = null,
  asof = "2026-10-15",
  readOnly = false,
  isOnline = globalThis.navigator?.onLine ?? true,
  replayFrames = null,
  onSelectChild,
  onRefresh,
}) {
  const { lang, tr, pickName } = useLang();
  const WARD_LABELS = lang === "en" ? WARD_LABELS_EN : WARD_LABELS_HI;
  const [supTab, setSupTab] = useState("SECTOR");
  const dqAuditEnabled = isFeatureEnabled("dq_audit");
  const thrViewEnabled = isFeatureEnabled("thr_view");
  const readinessEnabled = isFeatureEnabled("readiness");
  const impactEnabled = isFeatureEnabled("impact", true);
  const sunaiyeEnabled = isFeatureEnabled("sunaiye", true);
  const [dqEvents, setDqEvents] = useState([]);
  const [dqTypeFilter, setDqTypeFilter] = useState("ALL");
  const [thrCauses, setThrCauses] = useState(null);
  const [readinessByWard, setReadinessByWard] = useState({});
  const [impactRows, setImpactRows] = useState({});
  const [praiseDrafts, setPraiseDrafts] = useState({});
  const [praiseBusy, setPraiseBusy] = useState(false);
  const [praiseError, setPraiseError] = useState({});
  const [copiedCdpo, setCopiedCdpo] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [serverClusters, setServerClusters] = useState({});
  const [visitsSummary, setVisitsSummary] = useState(null);
  const [copiedDqWard, setCopiedDqWard] = useState("");
  const weightChecks = useLiveQuery(async () => {
    if (readOnly) return [];
    const checks = (await db.vhsnd_weight_checks.orderBy("updated_at").reverse().toArray())
      .filter((check) => !check.deleted_at);
    const sessions = await db.vhsnd_session.bulkGet(checks.map((check) => check.session_id));
    return checks.map((check, index) => ({ check, session: sessions[index] }))
      .filter((row) => row.session && !row.session.deleted_at);
  }, [readOnly], []);
  const [clusterAckMap, setClusterAckMap] = useState(() => {
    try {
      return JSON.parse(window.localStorage.getItem("nk_cluster_ack") || "{}");
    } catch {
      return {};
    }
  });

  async function loadSectorExtras() {
    if (readOnly || typeof navigator === "undefined" || !navigator.onLine) return;
    try {
      const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
      if (!token) return;
      const [clRes, visRes] = await Promise.all([
        fetch(apiUrl("/api/v1/supervisor/clusters"), { headers: { Authorization: `Bearer ${token}` } }).catch(() => null),
        fetch(apiUrl("/api/v1/supervisor/visits/summary"), { headers: { Authorization: `Bearer ${token}` } }).catch(() => null),
      ]);
      if (clRes?.ok) {
        const list = await clRes.json();
        if (Array.isArray(list)) {
          setServerClusters(Object.fromEntries(list.map((c) => [c.ward_id, c])));
        }
      }
      if (visRes?.ok) {
        setVisitsSummary(await visRes.json());
      }
    } catch {
      // Offline / unreachable: local fallback remains active
    }
  }

  async function loadDqEvents() {
    if (!dqAuditEnabled || typeof navigator === "undefined" || !navigator.onLine) return;
    try {
      const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
      const res = await fetch(apiUrl("/api/v1/supervisor/dq/events?resolved=false"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setDqEvents(await res.json());
      }
    } catch {
      // Offline / unreachable
    }
  }

  async function loadThrCauses() {
    if (!thrViewEnabled || typeof navigator === "undefined" || !navigator.onLine) return;
    try {
      const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
      const res = await fetch(apiUrl("/api/v1/supervisor/thr/causes"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setThrCauses(await res.json());
      }
    } catch {
      // Offline / unreachable
    }
  }

  async function loadReadiness() {
    if (!readinessEnabled || typeof navigator === "undefined" || !navigator.onLine) return;
    try {
      const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
      const res = await fetch(apiUrl(`/api/v1/supervisor/readiness?asof=${encodeURIComponent(asof)}`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        const byWard = {};
        for (const aww of data?.awws || []) {
          if (aww.ward_id) byWard[aww.ward_id] = aww;
        }
        setReadinessByWard(byWard);
      }
    } catch {
      // Offline / unreachable
    }
  }

  async function loadSupervisorImpact(signal) {
    try {
      const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
      const res = await fetch(apiUrl(`/api/v1/supervisor/impact?month=${encodeURIComponent(asof.slice(0, 7))}`), {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (signal.aborted) return;
        const byWard = {};
        for (const row of data?.items || data || []) {
          if (row.ward_id) byWard[row.ward_id] = row;
        }
        setImpactRows((current) => Object.fromEntries(Object.entries(byWard).map(([wardId, incoming]) => {
          const saved = current[wardId];
          const savedAt = Date.parse(saved?.verified_at || "") || 0;
          const incomingAt = Date.parse(incoming.verified_at || "") || 0;
          return [wardId, saved?.month === incoming.month && savedAt > incomingAt ? saved : incoming];
        })));
      }
    } catch {
      // Offline / fallback to local aggregate
    }
  }

  useEffect(() => {
    loadSectorExtras();
  }, [readOnly, asof]);

  useEffect(() => {
    if (supTab === "DQ_THR") {
      loadDqEvents();
      loadThrCauses();
      loadReadiness();
    }
  }, [supTab, dqAuditEnabled, thrViewEnabled, readinessEnabled, asof]);

  useEffect(() => {
    if (supTab !== "DQ_THR" || !impactEnabled || !isOnline || readOnly) return;
    const request = new AbortController();
    loadSupervisorImpact(request.signal);
    return () => request.abort();
  }, [supTab, impactEnabled, isOnline, readOnly, asof, session]);

  function handleUpdateClusterState(wardId, statusVal) {
    if (readOnly) return;
    const key = `${wardId}:${String(asof || "2026-10-15").slice(0, 7)}`;
    const next = {
      ...clusterAckMap,
      [key]: { status: statusVal, updated_at: new Date().toISOString() },
    };
    setClusterAckMap(next);
    try {
      window.localStorage.setItem("nk_cluster_ack", JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }

  async function handleDraftPraise(wardId, month, localPraise) {
    if (readOnly || praiseBusy) return;
    setPraiseBusy(true);
    let draft = localPraise || IMPACT_PRAISE_FALLBACK;
    try {
      if (navigator.onLine) {
        const token = await getAuthToken(session);
        const response = await fetch(apiUrl(`/api/v1/supervisor/impact/${wardId}/draft-praise?month=${encodeURIComponent(month)}`), {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (response.ok) draft = (await response.json()).praise_hi || draft;
      }
    } catch {
      // Use the local Hindi template when the server is unavailable.
    } finally {
      setPraiseDrafts((current) => ({ ...current, [wardId]: draft }));
      setPraiseBusy(false);
    }
  }

  async function handleVerifyImpact(wardStat, localMetrics) {
    if (readOnly || praiseBusy) return;
    const wardId = wardStat.wardId;
    const saved = impactRows[wardId];
    const recordId = saved?.month === localMetrics.month ? saved.id || wardId : wardId;
    const praise = (praiseDrafts[wardId] || "").trim();
    if (!praise) return;
    setPraiseBusy(true);
    setPraiseError((current) => ({ ...current, [wardId]: "" }));
    try {
      const token = await getAuthToken(session);
      const response = await fetch(apiUrl(`/api/v1/supervisor/impact/${recordId}/verify`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ month: localMetrics.month, praise_note: praise }),
      });
      if (!response.ok) throw new Error("Praise could not be saved");
      const saved = await response.json();
      setImpactRows((current) => ({ ...current, [wardId]: saved }));
    } catch {
      setPraiseError((current) => ({ ...current, [wardId]: tr(
        "शाबाशी भेजी नहीं जा सकी। दोबारा कोशिश करें।",
        "Could not send praise. Please try again.",
      ) }));
    } finally {
      setPraiseBusy(false);
    }
  }

  async function handleResolveDq(dqId, statusVal) {
    if (readOnly) return;
    try {
      const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
      const res = await fetch(apiUrl(`/api/v1/supervisor/dq/${dqId}/resolve`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: statusVal }),
      });
      if (res.ok) {
        setDqEvents((prev) => prev.filter((ev) => ev.dq_id !== dqId));
      }
    } catch {
      // Ignore when offline
    }
  }
  const [selectedWard, setSelectedWard] = useState("ward_3");
  const [updatingRefId, setUpdatingRefId] = useState(null);
  const [copiedBmo, setCopiedBmo] = useState(false);
  const [awwWard, setAwwWard] = useState("ward_5");
  const [awwName, setAwwName] = useState("");
  const [awwPin, setAwwPin] = useState("");
  const [autoPin, setAutoPin] = useState(true);
  const [createdCreds, setCreatedCreds] = useState(null);
  const [awwError, setAwwError] = useState("");

  async function handleAppointAww(e) {
    e.preventDefault();
    if (readOnly) return;
    setAwwError("");
    setCreatedCreds(null);
    if (!awwName.trim()) {
      setAwwError(tr("कृपया कार्यकर्ता का नाम दर्ज करें।", "Please enter the worker's name."));
      return;
    }
    if (!autoPin && awwPin.trim().length < 4) {
      setAwwError(tr("कस्टम पिन कम से कम 4 अंकों का होना चाहिए।", "Custom PIN must be at least 4 digits."));
      return;
    }

    let result;
    try {
      const token = await getAuthToken(session);
      const resp = await fetch(apiUrl("/api/v1/supervisor/awws"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ward_id: awwWard,
          name: awwName.trim(),
          name_hi: awwName.trim(),
          pin: autoPin ? undefined : awwPin.trim(),
          auto_generate_pin: autoPin,
        }),
      });
      if (!resp.ok) throw new Error("Worker appointment failed");
      result = await resp.json();
    } catch {
      setAwwError(tr(
        "कार्यकर्ता का खाता नहीं बना। इंटरनेट कनेक्शन जाँचें और फिर कोशिश करें।",
        "Could not create the worker's account. Check your connection and try again.",
      ));
      return;
    }

    await db.users.put({
      user_id: result.user_id,
      role: "AWW",
      ward_id: result.ward_id,
      name: result.name,
      name_hi: result.name_hi || result.name,
      training_status: "IN_PROGRESS",
      badge_on: false,
      abhyas_completed: false,
    });
    if (onRefresh) await onRefresh({ skipSync: true });

    setCreatedCreds(result);
    setAwwName("");
    setAwwPin("");
  }

  const wardStats = useMemo(() => {
    const groups = {};
    for (const wid of ["ward_1", "ward_2", "ward_3", "ward_4", "ward_5"]) {
      groups[wid] = {
        wardId: wid,
        label: WARD_LABELS[wid],
        total: 0,
        red: 0,
        yellow: 0,
        green: 0,
        earlyDrift: 0,
        items: [],
      };
    }

    for (const item of evaluatedChildren) {
      if (item.child.is_practice) continue;
      const wid = item.child.ward_id || "ward_3";
      const g =
        groups[wid] ||
        (groups[wid] = {
          wardId: wid,
          label: wid,
          total: 0,
          red: 0,
          yellow: 0,
          green: 0,
          earlyDrift: 0,
          items: [],
        });
      g.total += 1;
      g.items.push(item);
      if (item.risk.tier === "RED") g.red += 1;
      else if (item.risk.tier === "YELLOW") g.yellow += 1;
      else g.green += 1;
      if (item.risk.tier !== "GREEN" && item.risk.l1Class === "NORMAL") {
        g.earlyDrift += 1;
      }
    }

    const stockoutWards = new Set(thrStock.filter((s) => s.stockout_flag).map((s) => s.ward_id));
    const awwByWard = Object.fromEntries(users.filter((u) => u.role === "AWW").map((u) => [u.ward_id, u]));

    return Object.values(groups).map((g) => {
      const driftPct = g.total > 0 ? Math.round((g.earlyDrift / g.total) * 1000) / 10 : 0;
      const clusterFlag = driftPct > 15 && g.earlyDrift >= 5;
      const thrStockout = stockoutWards.has(g.wardId) || g.wardId === "ward_3";
      const aww = awwByWard[g.wardId];
      const awwTrained = aww ? aww.training_status === "COMPLETED" || Boolean(aww.abhyas_completed) : g.wardId !== "ward_5";
      const asofStr = String(asof || "2026-10-15").slice(0, 10);
      const repeatLethargyCount = g.items.filter(({ child }) => {
        const att = detailsMap[child.child_id]?.attendance || [];
        const distinctDays = new Set(
          att
            .filter((a) => !a.deleted_at && a.lethargic && String(a.date || "").slice(0, 10) <= asofStr)
            .map((a) => String(a.date).slice(0, 10)),
        );
        return distinctDays.size >= 3;
      }).length;
      const dangerSignCount = g.items.filter(({ risk }) =>
        (risk.l2Flags || []).includes("DANGER_SIGN"),
      ).length;
      return {
        ...g,
        driftPct,
        clusterFlag,
        thrStockout,
        awwTrained,
        aww,
        repeatLethargyCount,
        dangerSignCount,
      };
    });
  }, [evaluatedChildren, detailsMap, thrStock, users, asof, WARD_LABELS]);

  const dqIssues = useMemo(() => {
    const shrinking = [];
    for (const item of evaluatedChildren) {
      const meas = [...(detailsMap[item.child.child_id]?.measurements || [])].sort((a, b) =>
        String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
      );
      for (let i = 1; i < meas.length; i++) {
        if (
          typeof meas[i].len_ht_cm === "number" &&
          typeof meas[i - 1].len_ht_cm === "number" &&
          meas[i].len_ht_cm < meas[i - 1].len_ht_cm - 0.5
        ) {
          shrinking.push({
            childId: item.child.child_id,
            name: pickName(item.child),
            wardId: item.child.ward_id,
            prevCm: meas[i - 1].len_ht_cm,
            currCm: meas[i].len_ht_cm,
          });
        }
      }
    }
    return shrinking;
  }, [evaluatedChildren, detailsMap, pickName]);

  const thrSummary = useMemo(() => {
    let stockout = 0;
    let familyAbsent = 0;
    let collected = 0;
    for (const item of evaluatedChildren) {
      for (const t of detailsMap[item.child.child_id]?.thr || []) {
        if (t.collected) collected += 1;
        else if (t.miss_reason === "STOCKOUT") stockout += 1;
        else familyAbsent += 1;
      }
    }
    return { stockout, familyAbsent, collected };
  }, [evaluatedChildren, detailsMap]);

  const openReferrals = useMemo(
    () => referrals.filter((r) => isNrcReferral(r, facilities) && ["GENERATED", "SENT"].includes(r.status)),
    [referrals, facilities],
  );

  const trainedCount = wardStats.filter((w) => w.awwTrained).length;
  const stockoutWardCount = wardStats.filter((w) => w.thrStockout).length;
  const activeWard = wardStats.find((w) => w.wardId === selectedWard) || wardStats[0];
  const clusterWards = wardStats.filter((w) => w.clusterFlag);
  const totalSectorChildren = wardStats.reduce((s, w) => s + w.total, 0);

  const ewmaTargetWard = clusterWards[0] || activeWard;
  const ewmaHistory = useMemo(
    () =>
      ewmaTargetWard
        ? buildWardEwmaHistory({
            wardId: ewmaTargetWard.wardId,
            evaluatedChildren,
            detailsMap,
            asof,
            weeks: 12,
          })
        : null,
    [ewmaTargetWard, evaluatedChildren, detailsMap, asof],
  );
  const effectiveVisitsSummary = useMemo(
    () =>
      (!readOnly && visitsSummary) ||
      computeLocalVisitsSummary({ evaluatedChildren, detailsMap, asof }),
    [readOnly, visitsSummary, evaluatedChildren, detailsMap, asof],
  );
  const thr3MonthRows = useMemo(
    () => compute3MonthThrBreakdown({ evaluatedChildren, detailsMap, asof }),
    [evaluatedChildren, detailsMap, asof],
  );
  const wardHeapingRows = useMemo(
    () =>
      wardStats
        .map((w) =>
          detectWardHeapingShare({
            wardId: w.wardId,
            wardLabel: w.label,
            evaluatedChildren,
            detailsMap,
            asof,
          }),
        )
        .filter((h) => h.isHeaping),
    [wardStats, evaluatedChildren, detailsMap, asof],
  );

  async function handleUpdateReferral(refRow, nextStatus) {
    if (readOnly) return;
    setUpdatingRefId(refRow.ref_id);
    try {
      const nowIso = new Date().toISOString();
      const today = nowIso.slice(0, 10);
      const meta = buildSyncMeta({
        updated_at: nowIso,
        version: (refRow.version ?? 1) + 1,
        client_uuid: refRow.client_uuid,
      });
      const updated = {
        ...refRow,
        status: nextStatus,
        admitted_on: nextStatus === "ADMITTED" ? refRow.admitted_on || today : refRow.admitted_on,
        discharged_on: nextStatus === "DISCHARGED" ? today : refRow.discharged_on,
        ...meta,
      };
      const syncRow = {
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "referrals",
        record_id: updated.ref_id,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        payload: updated,
        ...meta,
      };
      await db.transaction("rw", db.referrals, db.sync_queue, async () => {
        await db.referrals.put(updated);
        await db.sync_queue.put(syncRow);
      });
      if (onRefresh) await onRefresh();
    } finally {
      setUpdatingRefId(null);
    }
  }

  async function handleCopyBmoDraft(w) {
    const text = tr(
      `आदरणीय चिकित्सा अधिकारी (BMO), ${w.label} में इस सप्ताह ${w.earlyDrift} बच्चों (${w.driftPct}%) में शुरुआती पोषण गिरावट का संभावित क्लस्टर संकेत देखा गया है (थ्रेशोल्ड 15% से अधिक)। कृपया निरीक्षण एवं पोषण सहायता हेतु निर्देश दें।`,
      `Respected Block Medical Officer (BMO), a possible cluster signal of early growth drift was observed in ${w.label} this week (${w.earlyDrift} children, ${w.driftPct}%, above the 15% threshold). Kindly review for supportive supervision.`,
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBmo(true);
      setTimeout(() => setCopiedBmo(false), 2000);
    } catch {
      // Ignore clipboard unavailability
    }
  }

  // SVG bar chart geometry
  const chartW = 360;
  const chartH = 170;
  const maxPct = Math.max(25, ...wardStats.map((w) => Math.ceil(w.driftPct + 5)));
  const thresholdY = chartH - 28 - (15 / maxPct) * (chartH - 52);

  return (
    <section className="stack" style={{ paddingBottom: "48px" }} aria-labelledby="sup-title">
      {/* Top Plum Bento Hero Banner */}
      <div
        className="rounded-3xl p-5 md:p-7 text-white shadow-lg"
        style={{ background: "linear-gradient(135deg, #5E3A73 0%, #7C5295 100%)" }}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-between gap-4">
            <div>
              <span className="inline-flex items-center px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider bg-white/15 text-white border border-white/20">
                {tr("मिशन पोषण 2.0 · सेक्टर अवलोकन", "Mission Poshan 2.0 · Sector Overview")}
              </span>
              <h1 id="sup-title" className="text-2xl md:text-3xl font-bold text-white mt-2 m-0">
                {tr("नमस्कार, मुख्य सेविका", "Namaskar, Mukhya Sevika")}
              </h1>
              <p className="text-sm text-white/85 mt-1 m-0">
                {tr(
                  `सैंपल ग्राम • 5 वार्ड • ${totalSectorChildren} बच्चे`,
                  `Sample Gram • 5 Wards • ${totalSectorChildren} Children`,
                )}
                {readOnly && replayFrames?.length > 0 && (() => {
                  const activeFrame = replayFrames[replayFrames.length - 1];
                  return (
                    <span>
                      {" · "}
                      {tr(
                        `रीप्ले (${asof}${activeFrame?.cluster_flag ? " · क्लस्टर" : ""})`,
                        `Replay (${asof}${activeFrame?.cluster_flag ? " · Cluster" : ""})`,
                      )}
                    </span>
                  );
                })()}
              </p>
            </div>

            {openReferrals.length > 0 && (
              <div className="nk-corner-card rounded-2xl p-4 pr-32 md:pr-40 bg-white/15 border border-white/25 text-white">
                <span className="nk-corner-petal nk-corner-petal-plum" aria-hidden="true" />
                <img src="/illustrations/nrc-care.png" alt="" className="nk-corner-img" />
                <div className="relative z-10 flex flex-col gap-2">
                  <span className="inline-flex items-center gap-1.5 self-start px-2.5 py-1 rounded-full text-xs font-bold bg-[#D98A7C] text-white">
                    <AlertTriangle size={13} aria-hidden="true" />
                    <span>
                      {tr(
                        `${openReferrals.length} NRC रेफरल पुष्टि बाकी`,
                        `${openReferrals.length} NRC referral(s) awaiting admission confirmation`,
                      )}
                    </span>
                  </span>
                  <p className="text-xs md:text-sm text-white/90 m-0">
                    {tr(
                      "एनआरसी भेजे गए बच्चों की अस्पताल में भर्ती की पुष्टि अभी लंबित है।",
                      "Admission confirmation at the NRC facility is still pending for referred children.",
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSupTab("REFERRALS")}
                    className="self-start px-4 py-2 rounded-xl bg-white text-[#5E3A73] font-bold text-sm hover:bg-[#F3E8FA] transition cursor-pointer min-h-[40px]"
                  >
                    {tr("रेफरल स्थिति देखें", "View Referral Status")}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Right: 3-Card Glass Bento Strip */}
          <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-1 gap-3">
            <button
              type="button"
              onClick={() => setSupTab("REFERRALS")}
              className="text-left rounded-2xl p-4 bg-white/15 hover:bg-white/20 border border-white/20 text-white transition flex items-center justify-between gap-3 cursor-pointer"
            >
              <div>
                <span className="text-xs font-semibold text-white/85 flex items-center gap-1.5">
                  <ClipboardCheck size={15} aria-hidden="true" />
                  {tr("खुले NRC रेफरल", "Open NRC Referrals")}
                </span>
                <strong className="text-2xl font-bold block mt-1">{openReferrals.length}</strong>
              </div>
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#D98A7C]/90 text-white">
                {tr("जाँचें", "Track")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSupTab("DQ_THR")}
              className="text-left rounded-2xl p-4 bg-white/15 hover:bg-white/20 border border-white/20 text-white transition flex items-center justify-between gap-3 cursor-pointer"
            >
              <div>
                <span className="text-xs font-semibold text-white/85 flex items-center gap-1.5">
                  <PackageX size={15} aria-hidden="true" />
                  {tr("THR स्टॉकआउट वार्ड", "THR Stockout Wards")}
                </span>
                <strong className="text-2xl font-bold block mt-1">{stockoutWardCount}</strong>
              </div>
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-white/20 text-white">
                {tr("आपूर्ति", "Supply")}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSupTab("DQ_THR")}
              className="text-left rounded-2xl p-4 bg-white/15 hover:bg-white/20 border border-white/20 text-white transition flex items-center justify-between gap-3 cursor-pointer"
            >
              <div>
                <span className="text-xs font-semibold text-white/85 flex items-center gap-1.5">
                  <Users size={15} aria-hidden="true" />
                  {tr("प्रशिक्षण तैयारी", "Training Readiness")}
                </span>
                <strong className="text-2xl font-bold block mt-1">
                  {trainedCount}/{wardStats.length}
                </strong>
              </div>
              <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-white/20 text-white">
                {tr("तैयारी", "Ready")}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="segmented-bar" style={{ gridTemplateColumns: "repeat(4, 1fr)" }} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={supTab === "SECTOR"}
          className={`seg-btn ${supTab === "SECTOR" ? "active" : ""}`}
          onClick={() => setSupTab("SECTOR")}
        >
          {tr("वार्ड सारांश", "Ward Summary")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={supTab === "REFERRALS"}
          className={`seg-btn ${supTab === "REFERRALS" ? "active" : ""}`}
          onClick={() => setSupTab("REFERRALS")}
        >
          {tr(`रेफरल (${referrals.length})`, `Referrals (${referrals.length})`)}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={supTab === "DQ_THR"}
          className={`seg-btn ${supTab === "DQ_THR" ? "active" : ""}`}
          onClick={() => setSupTab("DQ_THR")}
        >
          {tr("डेटा व THR", "DQ & THR")}
        </button>
        <button type="button" role="tab" aria-selected={supTab === "FOLLOWUPS"}
          className={`seg-btn ${supTab === "FOLLOWUPS" ? "active" : ""}`}
          onClick={() => setSupTab("FOLLOWUPS")}>
          {tr("फॉलो-अप", "Follow-ups")}
        </button>
      </div>

      {supTab === "FOLLOWUPS" && !readOnly && (
        <PromisesKept session={session} onRefresh={onRefresh}
          names={Object.fromEntries(Object.entries(detailsMap).map(([id, detail]) => [
            id, pickName(detail.child),
          ]))} />
      )}
      {supTab === "FOLLOWUPS" && readOnly && <p>{tr("रीप्ले में फॉलो-अप उपलब्ध नहीं हैं।", "Follow-ups are unavailable in replay.")}</p>}

      {supTab === "SECTOR" && (
        <>
          <WardAudit details={detailsMap} {...{ wards, users, asof, session, readOnly, thrStock, facilities, onSelectChild, onRefresh }} />
          {/* 2-Column Desktop Analytics Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Left: 5-Ward Early Drift Bar Chart */}
            <div className="card stack">
              <div className="row-between">
                <h3>{tr("वार्ड-वार शुरुआती गिरावट दर", "Early-Drift Rate by Ward")}</h3>
                <span className="info-pill" style={{ fontSize: "12px" }}>
                  {tr("सीमा: 15%", "Threshold: 15%")}
                </span>
              </div>

              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                width="100%"
                height="190"
                role="img"
                aria-label={tr("5 वार्ड शुरुआती गिरावट दर बार चार्ट", "5-Ward early drift bar chart")}
              >
                <line
                  x1="24"
                  y1={thresholdY}
                  x2={chartW - 24}
                  y2={thresholdY}
                  stroke="#D98A7C"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                />
                <text x={chartW - 26} y={thresholdY - 5} textAnchor="end" fontSize="10" fill="#D98A7C" fontWeight="700">
                  {tr("15% सीमा", "15% limit")}
                </text>

                {wardStats.map((w, idx) => {
                  const slotW = (chartW - 56) / wardStats.length;
                  const barW = Math.min(36, slotW - 14);
                  const x = 28 + idx * slotW + (slotW - barW) / 2;
                  const barH = Math.max(4, (w.driftPct / maxPct) * (chartH - 52));
                  const y = chartH - 28 - barH;
                  const fill = w.clusterFlag ? "#D98A7C" : w.wardId === selectedWard ? "#5E3A73" : "#9B7AB0";
                  return (
                    <g
                      key={w.wardId}
                      style={{ cursor: "pointer" }}
                      onClick={() => setSelectedWard(w.wardId)}
                    >
                      <rect x={x} y={y} width={barW} height={barH} rx="8" fill={fill} />
                      <text
                        x={x + barW / 2}
                        y={y - 5}
                        textAnchor="middle"
                        fontSize="10.5"
                        fontWeight="700"
                        fill="#2B2129"
                      >
                        {w.driftPct}%
                      </text>
                      <text
                        x={x + barW / 2}
                        y={chartH - 8}
                        textAnchor="middle"
                        fontSize="10.5"
                        fontWeight={w.wardId === selectedWard ? "700" : "500"}
                        fill="#2B2129"
                      >
                        {w.label}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Right: 12-Week EWMA Control Chart + Cluster Actions */}
            <div className="card stack">
              {ewmaHistory && ewmaHistory.points.length > 0 && (
                <>
                  <div className="row-between">
                    <h3>
                      {ewmaTargetWard.label} — {tr("12-सप्ताह EWMA नियंत्रण चार्ट", "12-Week EWMA Control Chart")}
                    </h3>
                    <span className="info-pill" style={{ fontSize: "12px" }}>
                      EWMA {serverClusters[ewmaTargetWard.wardId]?.ewma != null
                        ? `${Math.round(serverClusters[ewmaTargetWard.wardId].ewma * 1000) / 10}%`
                        : `${ewmaHistory.ewmaPct}%`}{" "}
                      · UCL {ewmaHistory.uclPct}%
                    </span>
                  </div>
                  {(() => {
                    const eW = 340;
                    const eH = 125;
                    const pX = 24;
                    const pY = 16;
                    const maxE = Math.max(25, ewmaHistory.uclPct + 5, ...ewmaHistory.points.map((p) => p.pct + 2));
                    const toY = (pctVal) => Number((eH - pY - (pctVal / maxE) * (eH - pY * 2)).toFixed(1));
                    const ptsCoords = ewmaHistory.points.map((pt, i) => ({
                      ...pt,
                      x: Number((pX + (i / Math.max(1, ewmaHistory.points.length - 1)) * (eW - pX * 2)).toFixed(1)),
                      yRate: toY(pt.pct),
                      yEwma: toY(pt.ewmaPct),
                    }));
                    const yUcl = toY(ewmaHistory.uclPct);
                    return (
                      <svg viewBox={`0 0 ${eW} ${eH}`} width="100%" height="125" role="img" aria-label="12-Week EWMA Control Chart">
                        <line x1={pX} y1={yUcl} x2={eW - pX} y2={yUcl} stroke="#D98A7C" strokeDasharray="4 4" strokeWidth="1.5" />
                        <text x={eW - pX} y={yUcl - 4} textAnchor="end" fontSize="9.5" fontWeight="700" fill="#D98A7C">
                          UCL ({ewmaHistory.uclPct}%)
                        </text>
                        <polyline
                          fill="none"
                          stroke="#C4B6C9"
                          strokeWidth="1.5"
                          points={ptsCoords.map((c) => `${c.x},${c.yRate}`).join(" ")}
                        />
                        <polyline
                          fill="none"
                          stroke="#5E3A73"
                          strokeWidth="2.6"
                          strokeLinecap="round"
                          points={ptsCoords.map((c) => `${c.x},${c.yEwma}`).join(" ")}
                        />
                        {ptsCoords.map((pt, i) => (
                          <circle
                            key={i}
                            cx={pt.x}
                            cy={pt.yEwma}
                            r={i === ptsCoords.length - 1 ? 4.5 : 2.5}
                            fill={pt.ewmaPct >= ewmaHistory.uclPct ? "#D98A7C" : "#5E3A73"}
                          />
                        ))}
                      </svg>
                    );
                  })()}
                  <div className="row-between" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    <span>{tr(`गृह भेंट सत्यापन: ${effectiveVisitsSummary.verified_count}/${effectiveVisitsSummary.total_visits} (${effectiveVisitsSummary.verified_pct}%)`, `Home visits verified: ${effectiveVisitsSummary.verified_count}/${effectiveVisitsSummary.total_visits} (${effectiveVisitsSummary.verified_pct}%)`)}</span>
                    <span>{tr("बैंगनी: EWMA · टेराकोटा: UCL", "Plum: EWMA · Terracotta: UCL")}</span>
                  </div>
                  {effectiveVisitsSummary.coaching_count > 0 && (
                    <p className="muted">{tr(
                      `${effectiveVisitsSummary.coaching_count} भेंटों में स्थान संकेत की समीक्षा सुझाई गई है।`,
                      `Location check suggested for ${effectiveVisitsSummary.coaching_count} visits. Review with the worker.`,
                    )}</p>
                  )}
                </>
              )}

              {clusterWards.length > 0 && (
                <div className="action-box stack" style={{ background: "#FDF8F3", borderColor: "#E8DDD5" }}>
                  <div className="row-between">
                    <span className="tier-pill tier-RED">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{tr("संभावित क्लस्टर संकेत", "Possible Cluster Signal")}</span>
                    </span>
                    {(() => {
                      const cw = clusterWards[0];
                      const ackKey = `${cw.wardId}:${String(asof || "2026-10-15").slice(0, 7)}`;
                      const st = clusterAckMap[ackKey]?.status || "DETECTED";
                      return (
                        <span className="info-pill" style={{ fontSize: "12px" }}>
                          {st === "ACTIONED"
                            ? tr("कार्रवाई दर्ज ✓", "Actioned ✓")
                            : st === "ACKNOWLEDGED"
                              ? tr("स्वीकृत (Acknowledged)", "Acknowledged")
                              : tr("नया संकेत (Detected)", "Detected")}
                        </span>
                      );
                    })()}
                  </div>
                  <p className="reason-text" style={{ fontSize: "14px" }}>
                    {clusterWards
                      .map((w) =>
                        tr(
                          `${w.label}: ${w.earlyDrift} बच्चे (${w.driftPct}%) शुरुआती गिरावट`,
                          `${w.label}: ${w.earlyDrift} children (${w.driftPct}%) early drift`,
                        ),
                      )
                      .join(" · ")}
                  </p>
                  <div className="pill-row">
                    <button
                      type="button"
                      className="primary-btn"
                      style={{ flex: 1 }}
                      onClick={() => setCopilotOpen(true)}
                    >
                      {tr("कारण जांचें (Investigate)", "Investigate Cluster")}
                    </button>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => handleCopyBmoDraft(clusterWards[0])}
                      style={{ flex: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
                    >
                      <Copy size={16} aria-hidden="true" />
                      <span>
                        {copiedBmo
                          ? tr("BMO संदेश कॉपी हुआ", "BMO Draft Copied")
                          : tr("BMO संदेश कॉपी करें", "Copy BMO Message")}
                      </span>
                    </button>
                  </div>
                  <div className="pill-row" style={{ gap: "8px" }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={readOnly}
                      style={{ flex: 1 }}
                      onClick={() => handleUpdateClusterState(clusterWards[0].wardId, "ACKNOWLEDGED")}
                    >
                      {tr("स्वीकार करें (Acknowledge)", "Acknowledge")}
                    </button>
                    <button
                      type="button"
                      className="secondary-btn"
                      disabled={readOnly}
                      style={{ flex: 1 }}
                      onClick={() => handleUpdateClusterState(clusterWards[0].wardId, "ACTIONED")}
                    >
                      {tr("कार्रवाई पूर्ण चिह्नित करें ✓", "Mark Actioned ✓")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Active Ward Detail */}
          {activeWard && (
            <div className="card stack">
              <div className="row-between">
                <h3>
                  {activeWard.label} — {tr("प्राथमिकता सूची", "Priority List")}
                </h3>
                {activeWard.clusterFlag ? (
                  <span className="tier-pill tier-RED">
                    {tr("संभावित क्लस्टर संकेत:", "Possible Cluster Signal:")} {activeWard.driftPct}%
                  </span>
                ) : (
                  <span className="info-pill">
                    {tr(
                      `कुल ${activeWard.total} · लाल ${activeWard.red} · पीला ${activeWard.yellow}`,
                      `Total ${activeWard.total} · Red ${activeWard.red} · Yellow ${activeWard.yellow}`,
                    )}
                  </span>
                )}
              </div>

              {(activeWard.repeatLethargyCount > 0 || activeWard.dangerSignCount > 0) && (
                <div className="pill-row" style={{ gap: "6px", flexWrap: "wrap" }}>
                  {activeWard.repeatLethargyCount > 0 && (
                    <span className="tier-inline tier-inline-YELLOW">
                      {tr(
                        `लगातार सुस्ती (3+ दिन): ${activeWard.repeatLethargyCount} बच्चे`,
                        `Repeated lethargy (3+ days): ${activeWard.repeatLethargyCount} child(ren)`,
                      )}
                    </span>
                  )}
                  {activeWard.dangerSignCount > 0 && (
                    <span className="tier-inline tier-inline-RED">
                      {tr(
                        `खतरे का संकेत (सुस्त): ${activeWard.dangerSignCount}`,
                        `Danger sign (lethargy): ${activeWard.dangerSignCount}`,
                      )}
                    </span>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {activeWard.items
                  .filter((it) => it.risk.tier !== "GREEN")
                  .slice(0, 12)
                  .map(({ child, risk }) => {
                    const avatarSrc = getChildAvatarSrc(child, risk.ageMonths);
                    return (
                      <button
                        key={child.child_id}
                        type="button"
                        className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-3.5 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3 cursor-pointer"
                        onClick={() => onSelectChild?.(child.child_id)}
                      >
                        <span className="nk-avatar-illus" aria-hidden="true">
                          <img src={avatarSrc} alt="" />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <strong className="text-[15px] text-[#2B2129] truncate">{pickName(child)}</strong>
                            <span
                              className="px-2.5 py-0.5 rounded-full text-xs font-bold shrink-0"
                              style={
                                risk.tier === "RED"
                                  ? { background: "#FEE2E2", color: "#B91C1C" }
                                  : { background: "#FEF3C7", color: "#B45309" }
                              }
                            >
                              {risk.tier === "RED" ? tr("तुरंत देखें", "Urgent") : tr("ध्यान दें", "Watch")}
                            </span>
                          </div>
                          <p className="muted text-xs mt-1 line-clamp-2">
                            {risk.ageMonths} {tr("माह", "mo")} · {lang === "en" ? risk.reasonEn : risk.reasonHi}
                          </p>
                        </div>
                      </button>
                    );
                  })}
              </div>
            </div>
          )}
        </>
      )}

      {supTab === "REFERRALS" && (
        <div className="card stack">
          <h3>{tr("रेफरल ट्रैकर", "Referral Tracker")}</h3>
          {referrals.length === 0 ? (
            <p className="muted">{tr("कोई रेफरल दर्ज नहीं है।", "No referrals recorded.")}</p>
          ) : (
            <div className="timeline-list">
              {referrals.map((r) => {
                const childInfo = detailsMap[r.child_id]?.child;
                const cName = pickName(childInfo) || r.child_id;
                const isAdmitted = r.status === "ADMITTED";
                const isDischarged = r.status === "DISCHARGED";
                const isNrc = isNrcReferral(r, facilities);
                const isComplete = r.status === "COMPLETED";
                const facility = facilities.find((entry) => entry.facility_id === r.facility_id);
                return (
                  <div key={r.ref_id} className="timeline-row stack">
                    <div className="row-between">
                      <strong>{cName}</strong>
                      <span className={isAdmitted || isDischarged || isComplete ? "tier-inline tier-inline-GREEN" : "info-pill"}>
                        {REF_STATUS_LABEL[r.status]?.[lang] || r.status}
                      </span>
                    </div>
                    <p className="muted">
                      {WARD_LABELS[r.ward_id] || r.ward_id} · {pickName(facility) || (isNrc ? "NRC" : "ANM / PHC")} · {referralReasonLabel(r.criteria, lang)}
                    </p>
                    <div className="pill-row">
                      {isNrc && !isAdmitted && !isDischarged && !isComplete && (
                        <button
                          type="button"
                          className="primary-btn"
                          style={{ width: "auto", padding: "8px 14px" }}
                          disabled={readOnly || updatingRefId === r.ref_id}
                          onClick={() => handleUpdateReferral(r, "ADMITTED")}
                        >
                          {tr("भर्ती पुष्टि करें", "Confirm Admitted")}
                        </button>
                      )}
                      {isNrc && isAdmitted && (
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ width: "auto", padding: "8px 14px" }}
                          disabled={readOnly || updatingRefId === r.ref_id}
                          onClick={() => handleUpdateReferral(r, "DISCHARGED")}
                        >
                          {tr("छुट्टी पूर्ण चिह्नित करें", "Mark Discharged")}
                        </button>
                      )}
                      {!isNrc && r.status === "SENT" && (
                        <button
                          type="button"
                          className="secondary-btn"
                          disabled={readOnly || updatingRefId === r.ref_id}
                          onClick={() => handleUpdateReferral(r, "COMPLETED")}
                        >
                          {tr("समीक्षा पूरी चिह्नित करें", "Mark Review Completed")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-link-btn"
                        onClick={() => onSelectChild?.(r.child_id)}
                      >
                        {tr("विवरण देखें", "View Details")}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {supTab === "DQ_THR" && (
        <div className="stack">
          {thrViewEnabled && (
            <div className="card stack">
              <h3>{tr("THR वितरण बनाम स्टॉकआउट विभाजन", "THR Uptake vs. Stockout Split")}</h3>
              <div className="pill-row">
                <span className="info-pill">{tr("प्राप्त:", "Collected:")} {thrCauses?.total_collected ?? thrSummary.collected}</span>
                <span className="info-pill">{tr("स्टॉकआउट (प्रशासन):", "Stockout (Admin):")} {thrCauses?.total_stockout ?? thrSummary.stockout}</span>
                <span className="info-pill">{tr("परिवार अनुपस्थित:", "Family Absent:")} {thrCauses?.total_family_absent ?? thrSummary.familyAbsent}</span>
                {thrCauses && (
                  <span className="info-pill">{tr("पलायन:", "Migrated:")} {thrCauses.total_migrated}</span>
                )}
              </div>

              {thrCauses?.wards?.length > 0 && (
                <div className="stack" style={{ gap: "10px", marginTop: "6px" }}>
                  {thrCauses.wards.map((w) => {
                    const tot = Math.max(1, w.entitled_count);
                    const pctCol = Math.round((w.collected_count / tot) * 100);
                    const pctStk = Math.round((w.stockout_count / tot) * 100);
                    const pctFam = Math.round((w.family_absent_count / tot) * 100);
                    const pctMig = Math.round((w.migrated_count / tot) * 100);
                    return (
                      <div key={w.ward_id} className="stack" style={{ gap: "4px" }}>
                        <div className="row-between">
                          <strong>{WARD_LABELS[w.ward_id] || w.ward_id}</strong>
                          {w.is_bottleneck && (
                            <span className="tier-inline tier-inline-RED">
                              <PackageX size={14} aria-hidden="true" />{" "}
                              {tr("स्टॉकआउट बाधा (≥25%)", "Bottleneck (≥25%)")}
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            height: "12px",
                            borderRadius: "999px",
                            overflow: "hidden",
                            background: "#e5e7eb",
                          }}
                          aria-label={`${w.ward_id} THR split`}
                        >
                          <div style={{ width: `${pctCol}%`, background: "#16a34a" }} title="Collected" />
                          <div style={{ width: `${pctStk}%`, background: "#dc2626" }} title="STOCKOUT" />
                          <div style={{ width: `${pctFam}%`, background: "#d97706" }} title="FAMILY_ABSENT" />
                          <div style={{ width: `${pctMig}%`, background: "#6b7280" }} title="MIGRATED" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {thr3MonthRows.length > 0 && (
                <div className="stack" style={{ gap: "8px", marginTop: "6px" }}>
                  <strong style={{ fontSize: "13px" }}>
                    {tr("पिछले 3 माह का मासिक THR रुझान (F10)", "3-Month THR Trend Split")}
                  </strong>
                  {thr3MonthRows.map((mRow) => {
                    const tot = Math.max(1, mRow.total);
                    const pC = Math.round((mRow.collected / tot) * 100);
                    const pS = Math.round((mRow.stockout / tot) * 100);
                    const pF = Math.round((mRow.familyAbsent / tot) * 100);
                    const pM = Math.round((mRow.migrated / tot) * 100);
                    return (
                      <div key={mRow.period} className="stack" style={{ gap: "3px" }}>
                        <div className="row-between" style={{ fontSize: "12px" }}>
                          <strong>{mRow.period}</strong>
                          <span className="muted">
                            {pC}% ✓ · {pS}% {tr("स्टॉकआउट", "stockout")}
                          </span>
                        </div>
                        <div style={{ display: "flex", height: "10px", borderRadius: "999px", overflow: "hidden", background: "#e5e7eb" }}>
                          <div style={{ width: `${pC}%`, background: "#16a34a" }} />
                          <div style={{ width: `${pS}%`, background: "#dc2626" }} />
                          <div style={{ width: `${pF}%`, background: "#d97706" }} />
                          <div style={{ width: `${pM}%`, background: "#6b7280" }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {thrCauses?.cdpo_draft_hi && (
                <div className="action-box stack" style={{ gap: "6px", marginTop: "6px" }}>
                  <strong>{tr("CDPO को भेजने हेतु ड्राफ्ट संदेश", "CDPO Escalation Draft")}</strong>
                  <p className="muted" style={{ whiteSpace: "pre-line" }}>{thrCauses.cdpo_draft_hi}</p>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={{ alignSelf: "flex-start", display: "inline-flex", alignItems: "center", gap: "6px" }}
                    onClick={() => {
                      navigator.clipboard?.writeText(thrCauses.cdpo_draft_hi);
                      setCopiedCdpo(true);
                      setTimeout(() => setCopiedCdpo(false), 2000);
                    }}
                  >
                    <Copy size={14} aria-hidden="true" />
                    <span>{copiedCdpo ? tr("कॉपी हो गया ✓", "Copied ✓") : tr("ड्राफ्ट कॉपी करें", "Copy Draft")}</span>
                  </button>
                </div>
              )}

              <p className="muted">
                {tr(
                  "स्टॉकआउट वाले महीनों को परिवार की अनदेखी (Drop-off) में नहीं गिना जाता।",
                  "Months with THR stockouts are excluded from family drop-off metrics.",
                )}
              </p>
            </div>
          )}

          {(!readOnly || dqAuditEnabled) && (
            <label className="grid gap-2 font-semibold">
              {tr("समीक्षा के लिए वार्ड", "Ward to review")}
              <select className="secondary-btn" value={selectedWard} onChange={(event) => setSelectedWard(event.target.value)}>
                {wardStats.map((ward) => <option key={ward.wardId} value={ward.wardId}>{ward.label}</option>)}
              </select>
            </label>
          )}
          {thrViewEnabled && selectedWard && <SupervisorThrPanel wardId={selectedWard}
            {...{ asof, session, readOnly, onRefresh }} />}
          {dqAuditEnabled && (
            <WardIntegrityReview wardId={selectedWard} {...{ asof, session, readOnly, onSelectChild }} />
          )}
          {!readOnly && <>
            <HouseholdLocationAudit wardId={selectedWard} {...{ detailsMap, onSelectChild }} />
            <MigratedChildren wardId={selectedWard} {...{ detailsMap, onSelectChild }} />
          </>}

          {dqAuditEnabled && (
            <div className="card stack">
              <div className="nk-corner-card rounded-2xl p-4 pr-32 md:pr-40 bg-[#FDF8F3] border border-[#E8DDD5]">
                <span className="nk-corner-petal" aria-hidden="true" />
                <img src="/illustrations/growth-tracking.png" alt="" className="nk-corner-img" />
                <div className="relative z-10 flex flex-col gap-2">
                  <h3 className="m-0">{tr("डेटा गुणवत्ता जांच", "Data-Quality Audit")}</h3>
                  <span className="info-pill self-start">
                    <ShieldAlert size={14} aria-hidden="true" /> {dqEvents.length || dqIssues.length}{" "}
                    {tr("संदिग्ध माप", "flagged events")} · {dqEvents.length > 0 ? "4w ↑" : "4w →"}
                  </span>
                </div>
              </div>
              {weightChecks.length > 0 && (
                <section aria-label={tr("वजन सत्र की जाँच", "Weighing session verifications")} className="stack">
                  <h4>{tr("वजन सत्र की जाँच", "Weighing session verifications")}</h4>
                  {weightChecks.map(({ check, session: weighing }) => (
                    <details key={check.session_id} className="action-box">
                      <summary>
                        {WARD_LABELS[check.ward_id] || check.ward_id} · {weighing.session_date} · {tr("तराजू", "Scale")} {weighing.scale_label}
                        {" · "}{check.completed_by ? tr("दोबारा माप दर्ज हैं", "Repeat readings recorded") : tr("जाँच बाकी है", "Verification pending")}
                      </summary>
                      <p>
                        {check.direction === "LOWER"
                          ? tr(`${check.eligible_count} में से ${check.shifted_count} माप अनुमान से कम`, `${check.shifted_count} of ${check.eligible_count} comparable readings were lower than expected`)
                          : tr(`${check.eligible_count} में से ${check.shifted_count} माप अनुमान से अधिक`, `${check.shifted_count} of ${check.eligible_count} comparable readings were higher than expected`)}
                      </p>
                      <WeightCheckEvidence check={check} />
                    </details>
                  ))}
                </section>
              )}
              {wardHeapingRows.length > 0 && (
                <div className="action-box stack" style={{ gap: "6px" }}>
                  <strong style={{ fontSize: "13px" }}>
                    {tr("हीपिंग / तराजू कोचिंग सुझाव (F9):", "Digit Heaping Coaching Drafts (F9):")}
                  </strong>
                  {wardHeapingRows.map((h) => (
                    <div key={h.wardId} className="stack" style={{ gap: "4px" }}>
                      <p className="muted" style={{ fontSize: "12.5px", color: "var(--text-high-contrast)" }}>
                        {lang === "en" ? h.coachingDraftEn : h.coachingDraftHi}
                      </p>
                      <button
                        type="button"
                        className="secondary-btn"
                        style={{ alignSelf: "flex-start", padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                        onClick={() => {
                          navigator.clipboard?.writeText(lang === "en" ? h.coachingDraftEn : h.coachingDraftHi);
                          setCopiedDqWard(h.wardId);
                          setTimeout(() => setCopiedDqWard(""), 1800);
                        }}
                      >
                        <Copy size={13} aria-hidden="true" />
                        <span>{copiedDqWard === h.wardId ? tr("कॉपी हो गया ✓", "Copied ✓") : tr("कोचिंग संदेश कॉपी करें", "Copy Coaching Msg")}</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {dqEvents.length > 0 && (
                <div className="stack" style={{ gap: "8px" }}>
                  <select
                    value={dqTypeFilter}
                    onChange={(e) => setDqTypeFilter(e.target.value)}
                    aria-label={tr("त्रुटि प्रकार फ़िल्टर", "Filter DQ type")}
                  >
                    <option value="ALL">{tr("सभी प्रकार", "All Types")}</option>
                    <option value="SHRINKING_HEIGHT">SHRINKING_HEIGHT</option>
                    <option value="IMPLAUSIBLE_GAIN">IMPLAUSIBLE_GAIN</option>
                    <option value="HEAPING">HEAPING</option>
                    <option value="BULK_ENTRY">BULK_ENTRY</option>
                    <option value="BACKFILL_ENTRY">BACKFILL_ENTRY</option>
                    <option value="REPEATED_VALUE">REPEATED_VALUE</option>
                  </select>
                  <div className="timeline-list">
                    {dqEvents
                      .filter((ev) => dqTypeFilter === "ALL" || ev.type === dqTypeFilter)
                      .slice(0, 10)
                      .map((ev) => (
                        <div key={ev.dq_id} className="timeline-row stack" style={{ gap: "6px" }}>
                          <div className="row-between">
                            <strong>{ev.type}</strong>
                            <span className="muted">
                              {WARD_LABELS[ev.ward_id] || ev.ward_id} · {ev.user_id || "—"}
                            </span>
                          </div>
                          <div className="row-between" style={{ gap: "6px", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="secondary-btn"
                              disabled={readOnly}
                              onClick={() => handleResolveDq(ev.dq_id, "re-measured")}
                            >
                              {tr("पुनः माप", "re-measured")}
                            </button>
                            <button
                              type="button"
                              className="secondary-btn"
                              disabled={readOnly}
                              onClick={() => handleResolveDq(ev.dq_id, "confirmed")}
                            >
                              {tr("पुष्ट", "confirmed")}
                            </button>
                            <button
                              type="button"
                              className="secondary-btn"
                              disabled={readOnly}
                              onClick={() => handleResolveDq(ev.dq_id, "device issue")}
                            >
                              {tr("मशीन त्रुटि", "device issue")}
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}
              {dqEvents.length === 0 && (
                dqIssues.length === 0 ? (
                  <p className="muted">
                    {tr("कोई घटती लंबाई या बड़ी त्रुटि नहीं मिली।", "No shrinking heights or major anomalies found.")}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {dqIssues.slice(0, 10).map((d, idx) => (
                      <button
                        key={`${d.childId}_${idx}`}
                        type="button"
                        className="w-full text-left rounded-2xl bg-white border border-[#E8DDD5] p-3.5 shadow-xs hover:border-[#7C5295] transition flex items-center gap-3 cursor-pointer"
                        onClick={() => onSelectChild?.(d.childId)}
                      >
                        <span className="nk-avatar-illus" aria-hidden="true">
                          <img src="/illustrations/child-boy.png" alt="" />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <strong className="text-[15px] text-[#2B2129] truncate">{d.name}</strong>
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#F3E8FA] text-[#5E3A73] shrink-0">
                              {WARD_LABELS[d.wardId] || d.wardId}
                            </span>
                          </div>
                          <span className="inline-flex items-center mt-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#D98A7C]/20 text-[#8E2425]">
                            {tr("लंबाई घटी:", "Height shrunk:")} {d.prevCm} {tr("सेमी", "cm")} → {d.currCm}{" "}
                            {tr("सेमी", "cm")}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>
          )}

          {readinessEnabled && (
            <div className="card stack">
              <h3>{tr("कार्यकर्ता प्रशिक्षण तैयारी (Abhyas)", "Worker Training Readiness (Abhyas)")}</h3>
              <div className="timeline-list">
                {wardStats.map((w) => {
                  const srv = readinessByWard[w.wardId];
                  const status = srv?.readiness_status || (w.awwTrained ? "FIELD_READY" : "IN_TRAINING");
                  const suggestions = srv?.coaching_suggestions || [];
                  const chipLabel =
                    status === "FIELD_READY"
                      ? tr("फ़ील्ड के लिए तैयार ✓", "Field Ready ✓")
                      : status === "NEEDS_SUPPORT"
                      ? tr("सहायता की आवश्यकता", "Needs Support")
                      : tr("प्रशिक्षण में", "In Training");
                  return (
                    <div key={w.wardId} className="timeline-row row-between">
                      <div>
                        <strong>{pickName(srv || w.aww) || w.label}</strong>
                        <p className="muted">{w.label}</p>
                        {suggestions.length > 0 ? (
                          <p className="muted" style={{ fontSize: "12px", marginTop: "2px" }}>
                            {suggestions.join(" · ")}
                          </p>
                        ) : (
                          status !== "FIELD_READY" && (
                            <p className="muted" style={{ fontSize: "12px", marginTop: "2px" }}>
                              {tr("कोचिंग सुझाव: अभ्यास मॉड्यूल पूरा करें", "Coaching: complete Abhyas practice modules")}
                            </p>
                          )
                        )}
                      </div>
                      <span className={status === "FIELD_READY" ? "tier-inline tier-inline-GREEN" : "tier-inline tier-inline-YELLOW"}>
                        {status === "FIELD_READY" && <CheckCircle2 size={14} aria-hidden="true" />}
                        <span>{chipLabel}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {impactEnabled && (
            <div className="card stack">
              <div className="row-between">
                <h3>{tr("मेरा प्रभाव सत्यापन एवं प्रोत्साहन (F6)", "Worker Impact Verification & Praise")}</h3>
                {sunaiyeEnabled && (
                  <span className="info-pill">
                    {tr("सुनिए परामर्श:", "Sunaiye plays:")}{" "}
                    {Object.values(detailsMap).reduce(
                      (acc, d) => acc + (d.counsellingPlays?.filter((p) => !p.deleted_at)?.length || 0),
                      0,
                    )}
                  </span>
                )}
              </div>
              <p className="muted">
                {tr(
                  "वार्ड-वार गैर-प्रतिस्पर्धी सारांश (कोई रैंकिंग नहीं) — सुपरवाइज़र सत्यापन और प्रोत्साहन संदेश भेजें।",
                  "Non-ranking per-ward summary (alphabetical) — verify impact cards and send encouragement.",
                )}
              </p>
              <div className="timeline-list">
                {wardStats.map((w) => {
                  const localImp = computeLocalWorkerImpact({
                    evaluatedChildren: w.items,
                    detailsMap,
                    asof,
                  });
                  const cached = impactRows[w.wardId];
                  const srvImp = !readOnly && cached?.month === localImp.month ? cached : null;
                  const merged = srvImp ? { ...localImp, ...srvImp } : localImp;
                  const coaching = isOnline && srvImp?.next_focus_hi && srvImp.next_focus_en
                    ? srvImp
                    : computeLocalImpactFeedback({
                        stats: merged, evaluatedChildren: w.items, detailsMap, asof, worker: w.aww, wardId: w.wardId,
                      });
                  const verifyEntry =
                    (merged.verified_at ? { verified_at: merged.verified_at, praise_note: merged.praise_note } : null);
                  const ratioStr =
                    merged.actions_opened > 0
                      ? `${merged.actions_closed}/${merged.actions_opened}`
                      : String(merged.actions_closed);
                  return (
                    <div key={w.wardId} className="timeline-row stack" style={{ gap: "6px" }}>
                      <div className="row-between">
                        <strong>
                          {w.label} · {pickName(w.aww) || w.aww?.user_id || tr("आंगनवाड़ी कार्यकर्ता", "AWW")}
                        </strong>
                        <span className={verifyEntry ? "tier-inline tier-inline-GREEN" : "tier-inline tier-inline-YELLOW"}>
                          {verifyEntry ? tr("सत्यापित ✓", "Verified ✓") : tr("प्रतीक्षित", "Pending")}
                        </span>
                      </div>
                      <p className="muted" style={{ fontSize: "13px" }}>
                        {tr(
                          `निगरानी: ${merged.children_followed} · सुधार (21+ दिन): ${merged.improved} · समय पूर्व पहचान: ${merged.flagged_early} · कार्य: ${ratioStr}`,
                          `Followed: ${merged.children_followed} · Improved (21d+): ${merged.improved} · Early: ${merged.flagged_early} · Actions: ${ratioStr}`,
                        )}
                      </p>
                      {(merged.badges || []).map((badge) => IMPACT_BADGES[badge] && (
                        <span key={badge} className="tier-inline tier-inline-GREEN">{tr(...IMPACT_BADGES[badge])}</span>
                      ))}
                      {merged.on_time_pct != null && (
                        <p className="muted">{tr(
                          `समय पर फॉलो-अप: ${merged.on_time_pct}%`,
                          `On-time follow-ups: ${merged.on_time_pct}%`,
                        )}</p>
                      )}
                      <p className="muted">
                        <strong>{tr("सहायता के सुझाव", "Support suggestions")}</strong>
                        {" · "}{firstImpactSentence(tr(coaching.next_focus_hi, coaching.next_focus_en))}
                      </p>
                      {praiseError[w.wardId] && <p role="alert">{praiseError[w.wardId]}</p>}
                      {verifyEntry?.praise_note ? (
                        <p className="muted" style={{ color: "#2F483B", fontSize: "12px" }}>
                          ★ {verifyEntry.praise_note}
                        </p>
                      ) : (
                        <div className="row-between" style={{ gap: "6px", flexWrap: "wrap" }}>
                          <input
                            type="text"
                            className="plain-input"
                            style={{ flex: 1, minWidth: "160px" }}
                            maxLength={500}
                            disabled={praiseBusy}
                            value={praiseDrafts[w.wardId] || ""}
                            onChange={(e) =>
                              setPraiseDrafts((prev) => ({ ...prev, [w.wardId]: e.target.value }))
                            }
                            placeholder={tr("प्रोत्साहन संदेश (वैकल्पिक)", "Optional praise note...")}
                          />
                          <button
                            type="button"
                            className="secondary-btn"
                            disabled={readOnly || praiseBusy}
                            onClick={() => handleDraftPraise(w.wardId, merged.month, coaching.feedback_hi)}
                          >
                            {tr("शाबाशी का मसौदा", "Draft Hindi Praise")}
                          </button>
                          <button
                            type="button"
                            className="secondary-btn"
                            disabled={readOnly || praiseBusy || !praiseDrafts[w.wardId]?.trim()}
                            onClick={() => handleVerifyImpact(w, merged)}
                          >
                            {tr("शाबाशी भेजें", "Send Praise")}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="card stack">
        <h3 style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <KeyRound size={18} aria-hidden="true" />{" "}
          {tr("AWW नियुक्ति / पासवर्ड प्रबंधन", "AWW Appointment & PIN Management")}
        </h3>
        <p className="muted">
          {tr(
            "नए कार्यकर्ता की नियुक्ति करें या किसी वार्ड का कार्यकर्ता बदलें और लॉगिन पिन बनाएं।",
            "Appoint a new worker or update a ward worker and generate their login PIN.",
          )}
        </p>
        <form onSubmit={handleAppointAww} className="stack">
          <label className="field">
            <span>{tr("वार्ड चुनें:", "Select Ward:")}</span>
            <select value={awwWard} onChange={(e) => setAwwWard(e.target.value)}>
              {Object.entries(WARD_LABELS).map(([wid, lbl]) => (
                <option key={wid} value={wid}>{lbl}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{tr("कार्यकर्ता का नाम:", "Worker Name:")}</span>
            <input
              type="text"
              className="plain-input"
              value={awwName}
              onChange={(e) => setAwwName(e.target.value)}
              placeholder={tr("उदा. सुनीता देवी", "e.g. Sunita Devi")}
            />
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "14px" }}>
            <input
              type="checkbox"
              checked={autoPin}
              onChange={(e) => setAutoPin(e.target.checked)}
            />
            <span>{tr("स्वचालित 4-अंक पिन बनाएं (Auto-create PIN)", "Auto-create 4-digit PIN")}</span>
          </label>
          {!autoPin && (
            <label className="field">
              <span>{tr("कस्टम पिन (4+ अंक):", "Custom PIN (4+ digits):")}</span>
              <input
                type="text"
                className="plain-input"
                value={awwPin}
                onChange={(e) => setAwwPin(e.target.value)}
                placeholder={tr("उदा. 4589", "e.g. 4589")}
              />
            </label>
          )}
          {awwError && <p style={{ color: "var(--tier-red)" }}>{awwError}</p>}
          <button type="submit" className="primary-btn" disabled={readOnly}>
            {tr("क्रेडेंशियल बनाएं / बदलें", "Create / Update Credentials")}
          </button>
        </form>

        {createdCreds && (
          <div className="action-box">
            <strong>{tr("नया AWW क्रेडेंशियल तैयार है:", "New AWW Credentials Ready:")}</strong>
            <p style={{ marginTop: "4px" }}>
              {tr("वार्ड:", "Ward:")} <strong>{createdCreds.ward_id}</strong> · User ID:{" "}
              <code>{createdCreds.user_id}</code> · PIN: <code>{createdCreds.pin}</code>
            </p>
          </div>
        )}
      </div>
      <ClusterCopilotDrawer
        open={copilotOpen}
        wardStat={clusterWards[0] || activeWard}
        evaluatedChildren={evaluatedChildren}
        detailsMap={detailsMap}
        session={session}
        asof={asof}
        readOnly={readOnly}
        onClose={() => setCopilotOpen(false)}
      />
    </section>
  );
}
