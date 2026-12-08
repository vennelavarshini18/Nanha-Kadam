import { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, CalendarCheck, ChevronLeft, ChevronRight, Cpu, History, Home, Lock, LogOut, MessageCircle, Settings, Users } from "lucide-react";
import AboutAiModal from "./components/AboutAiModal.jsx";
import AbhyasView from "./components/AbhyasView.jsx";
import ActionDetail from "./components/ActionDetail.jsx";
import AwwHome from "./components/AwwHome.jsx";
import BottomNav from "./components/BottomNav.jsx";
import { FootprintLogo } from "./components/BrandIllustrations.jsx";
import ChildTimeline from "./components/ChildTimeline.jsx";
import ChildRegistration from "./components/ChildRegistration.jsx";
import FirstRunIntro from "./components/FirstRunIntro.jsx";
import GrowingChildOverview from "./components/GrowingChildOverview.jsx";
import LandingPage from "./components/LandingPage.jsx";
import LactatingMotherDetail from "./components/LactatingMotherDetail.jsx";
import LoginView from "./components/LoginView.jsx";
import MaternalProfile from "./components/MaternalProfile.jsx";
import MeasurementForm from "./components/MeasurementForm.jsx";
import PoochhiyeModal from "./components/PoochhiyeModal.jsx";
import { indiaDate, millisecondsUntilIndiaMidnight } from "./lib/calendarDate.js";
import PregnantWomanDetail from "./components/PregnantWomanDetail.jsx";
import ReferralSlip from "./components/ReferralSlip.jsx";
import SettingsSheet from "./components/SettingsSheet.jsx";
import SupervisorDashboard from "./components/SupervisorDashboard.jsx";
import SyncPanel from "./components/SyncPanel.jsx";
import { queueMeasurementDeletion } from "./lib/measurementDeletion.js";
import VhsndBatchView from "./components/VhsndBatchView.jsx";
import { db, ensureDbReady, migrateMaternalLocalStorage, selectRememberedOfflineDatabase, unlockOfflineDatabase } from "./db/dexie.js";
import { loadSeedBundle, resetDemoData } from "./db/seed.js";
import { isFeatureEnabled } from "./lib/features.js";
import { LanguageProvider, useLang } from "./lib/i18n.js";
import { evaluateChildRisk, TIER_ORDER } from "./lib/riskEngine.js";
import { loadLactatingMothers } from "./lib/lactatingMothers.js";
import { getOriginLabel, popNavSnapshot, pushNavSnapshot } from "./lib/navigation.js";
import { loadPregnantWomen } from "./lib/pregnantWomen.js";
import {
  buildReplayDates,
  fetchReplayFrames,
  filterSectorDataByAsof,
  REPLAY_FRAME_COUNT,
} from "./lib/replay.js";
import { importOfflineAccess, verifyOfflineAccess } from "./lib/offlineAccess.js";
import { clearLocalSession, restoreAuthenticatedSession, restoreOfflineSession, saveSessionForCachedAccount, syncNow, syncQueueCounts } from "./lib/syncClient.js";

function readStorage(key, fallback) {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted/private mode
  }
}

class RouteErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError() {
    return { hasError: true, message: "Unexpected rendering error" };
  }

  componentDidCatch() {
    console.error("RouteErrorBoundary caught");
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto my-8 max-w-md rounded-3xl border border-[#E8DDD5] bg-white p-6 shadow-md text-center space-y-4">
          <h2 className="text-lg font-bold text-[#2B2129]">
            Something went wrong
          </h2>
          <p className="text-sm text-[#6E626A] break-words">
            {this.state.message}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              className="rounded-full bg-[#5E3A73] hover:bg-[#4A2C5C] text-white text-sm font-semibold px-5 py-2.5 cursor-pointer transition"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
            <button
              type="button"
              className="rounded-full border border-[#E8DDD5] bg-[#FDF8F3] hover:bg-[#F3E8FA] text-[#2B2129] text-sm font-semibold px-5 py-2.5 cursor-pointer transition"
              onClick={() => {
                this.setState({ hasError: false, message: "" });
                this.props.onBackToLogin?.();
              }}
            >
              Back to Login
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppInner() {
  const { lang, toggleLang, tr, t, pickName } = useLang();
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncConflictCount, setSyncConflictCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [syncAuthRequired, setSyncAuthRequired] = useState(false);
  const [wardInfo, setWardInfo] = useState(null);
  const [evaluatedChildren, setEvaluatedChildren] = useState([]);
  const [maternalBeneficiaries, setMaternalBeneficiaries] = useState([]);
  const [detailsMap, setDetailsMap] = useState({});
  const [sectorMeta, setSectorMeta] = useState({ referrals: [], thrStock: [], users: [] });
  const [rawSnapshot, setRawSnapshot] = useState(null);
  const [today, setToday] = useState(indiaDate);
  const [replayEndAsof, setReplayEndAsof] = useState("2026-10-15");
  const [appAsof, setAppAsof] = useState(today);
  const [demoMode, setDemoMode] = useState(() => readStorage("nk_demo_mode", "1") === "1");
  const [replayWeekIdx, setReplayWeekIdx] = useState(null);
  const [replayServerFrames, setReplayServerFrames] = useState(null);
  const lastFetchedReplayKeyRef = useRef("");
  const sessionGenerationRef = useRef(0);
  const [showOverview, setShowOverview] = useState(false);
  const [showCredentialLogin, setShowCredentialLogin] = useState(false);
  const [view, setView] = useState({ screen: "HOME", childId: null, womanId: null, motherId: null });
  const [pregnantWomen, setPregnantWomen] = useState([]);
  const [lactatingMothers, setLactatingMothers] = useState([]);

  const selectedPregnantWoman = useMemo(
    () => (view.womanId ? pregnantWomen.find((w) => w.id === view.womanId) || null : null),
    [pregnantWomen, view.womanId],
  );


  const selectedLactatingMother = useMemo(
    () => (view.motherId ? lactatingMothers.find((m) => m.id === view.motherId) || null : null),
    [lactatingMothers, view.motherId],
  );
  const [awwTab, setAwwTab] = useState("QUEUE");
  const [awwHomeState, setAwwHomeState] = useState({
    selectedCategory: null,
    allFilter: "ALL",
    homeVisitFilter: "ALL",
    searchQuery: "",
  });
  const [navStack, setNavStack] = useState([]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [poochhiyeOpen, setPoochhiyeOpen] = useState(false);
  const [aboutAiOpen, setAboutAiOpen] = useState(false);
  const [syncPanelOpen, setSyncPanelOpen] = useState(false);
  const [showIntro, setShowIntro] = useState(() => readStorage("nk_intro_seen", "0") !== "1");
  const [textSize, setTextSize] = useState(() => readStorage("nk_text_size", "md"));
  const [highContrast, setHighContrast] = useState(
    () => readStorage("nk_high_contrast", "0") === "1",
  );

  useEffect(() => {
    document.documentElement.dataset.textSize = textSize;
    writeStorage("nk_text_size", textSize);
  }, [textSize]);

  useEffect(() => {
    document.documentElement.dataset.contrast = highContrast ? "high" : "normal";
    writeStorage("nk_high_contrast", highContrast ? "1" : "0");
  }, [highContrast]);

  useEffect(() => {
    let timer;
    function updateToday() {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(indiaDate(now));
      timer = window.setTimeout(updateToday, millisecondsUntilIndiaMidnight(now));
    }
    updateToday();
    window.addEventListener("focus", updateToday);
    window.addEventListener("pageshow", updateToday);
    document.addEventListener("visibilitychange", updateToday);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", updateToday);
      window.removeEventListener("pageshow", updateToday);
      document.removeEventListener("visibilitychange", updateToday);
    };
  }, []);

  const demoReplay = Boolean(session?.demoMode && demoMode);
  const canOpenPoochhiye = session?.scope === "AWW" && view.screen === "HOME" && isFeatureEnabled("poochhiye");
  const openPoochhiye = () => setPoochhiyeOpen(true);
  const replayEnabled = isFeatureEnabled("replay", true) && demoReplay;
  const replayDates = useMemo(
    () => buildReplayDates(replayEndAsof, REPLAY_FRAME_COUNT),
    [replayEndAsof],
  );
  const isReplayActive = Boolean(session && replayEnabled && replayWeekIdx !== null);
  const effectiveAsof = isReplayActive ? replayDates[replayWeekIdx] || replayEndAsof : today;

  const navigateTo = useCallback(
    (nextView, meta = {}, replace = false) => {
      if (isReplayActive && ["MEASURE", "VHSND", "REGISTER_CHILD"].includes(nextView?.screen)) {
        return;
      }
      setPoochhiyeOpen(false);
      const nextStack =
        replace ? navStack : nextView?.screen === "HOME"
          ? []
          : pushNavSnapshot(navStack, {
              view,
              awwTab,
              awwHomeState,
              sessionScope: session?.scope,
              ...meta,
            });
      setNavStack(nextStack);
      setView(nextView);
      try {
        window.history[replace ? "replaceState" : "pushState"](
          { view: nextView, awwTab, awwHomeState, navStack: nextStack },
          "",
        );
      } catch {
        // Ignore history errors
      }
    },
    [isReplayActive, navStack, view, awwTab, awwHomeState, session?.scope],
  );

  const navigateBack = useCallback(() => {
    const { previous, nextStack } = popNavSnapshot(navStack);
    const targetView = previous?.view || { screen: "HOME", childId: null, womanId: null, motherId: null };
    const targetTab = previous?.awwTab ?? awwTab;
    const targetHomeState = previous?.awwHomeState ?? awwHomeState;

    setNavStack(nextStack);
    setView(targetView);
    if (previous?.awwTab !== undefined) setAwwTab(targetTab);
    if (previous?.awwHomeState !== undefined) setAwwHomeState(targetHomeState);

    try {
      window.history.replaceState(
        { view: targetView, awwTab: targetTab, awwHomeState: targetHomeState, navStack: nextStack },
        "",
      );
    } catch {
      // Ignore history errors
    }
  }, [navStack, awwTab, awwHomeState]);

  useEffect(() => {
    const onPopState = (event) => {
      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (syncPanelOpen) {
        setSyncPanelOpen(false);
        return;
      }
      setPoochhiyeOpen(false);
      if (event.state?.view) {
        setView(event.state.view);
        if (event.state.awwTab !== undefined) setAwwTab(event.state.awwTab);
        if (event.state.awwHomeState !== undefined) setAwwHomeState(event.state.awwHomeState);
        if (Array.isArray(event.state.navStack)) setNavStack(event.state.navStack);
      } else {
        setNavStack([]);
        setView({ screen: "HOME", childId: null, womanId: null, motherId: null });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [settingsOpen, syncPanelOpen]);

  const applySnapshotState = useCallback((snapshot, targetSession, targetAsof) => {
    if (!snapshot || !targetSession) return;
    const sliced = filterSectorDataByAsof(snapshot, targetAsof);
    setSectorMeta({
      referrals: sliced.referrals,
      thrStock: sliced.thrStock,
      users: snapshot.users || [],
    });
    setAppAsof(targetAsof);

    const wards = snapshot.wards || [];
    const currentWard =
      wards.find((w) => w.ward_id === targetSession.wardId) || wards[0] || null;
    setWardInfo(currentWard);

    const centreDaysByWard = {};
    for (const cd of snapshot.centreDays || []) {
      if (!cd.ward_id) continue;
      if (!centreDaysByWard[cd.ward_id]) centreDaysByWard[cd.ward_id] = [];
      centreDaysByWard[cd.ward_id].push(cd);
    }

    const hhMap = Object.fromEntries((snapshot.households || []).map((h) => [h.household_id, h]));
    const groupByChild = (rows) => {
      const map = {};
      for (const r of rows || []) {
        if (!map[r.child_id]) map[r.child_id] = [];
        map[r.child_id].push(r);
      }
      return map;
    };

    const measBy = groupByChild(sliced.measurements);
    const riskBy = groupByChild(snapshot.riskHistory);
    const facilities = Object.fromEntries((snapshot.facilities || []).map((row) => [row.facility_id, row.type]));
    const attBy = groupByChild(sliced.attendance);
    const thrBy = groupByChild(sliced.thr);
    const illBy = groupByChild(sliced.illness);
    const immBy = groupByChild(sliced.immunisation);
    const notesBy = groupByChild(sliced.ashaNotes);
    const actionsBy = groupByChild(sliced.actions);
    const visitsBy = groupByChild(sliced.visits);
    const referralsBy = groupByChild(sliced.referrals.map((row) => ({
      ...row, facility_type: facilities[row.facility_id] || row.facility_type,
    })));
    const playsBy = groupByChild(sliced.counsellingPlays);

    const nextDetails = {};
    const evaluated = (snapshot.children || [])
      .filter((c) => !c.deleted_at)
      .map((child) => {
        const cMeas = measBy[child.child_id] || [];
        const cAtt = attBy[child.child_id] || [];
        const cThr = thrBy[child.child_id] || [];
        const cIll = illBy[child.child_id] || [];
        const cImm = immBy[child.child_id] || [];
        const cNotes = notesBy[child.child_id] || [];
        const cReferrals = referralsBy[child.child_id] || [];
        const cRiskHistory = (riskBy[child.child_id] || []).filter((entry) =>
          !entry.source_meas_id || cMeas.some((row) => row.meas_id === entry.source_meas_id
            && row.updated_at === entry.source_measurement_updated_at && !row.dq_flagged));
        const centreDays = centreDaysByWard[child.ward_id] || [];

        const risk = evaluateChildRisk({
          child,
          household: hhMap[child.household_id] || null,
          measurements: cMeas,
          attendance: cAtt,
          thr: cThr,
          illness: cIll,
          immunisation: cImm,
          centreDays,
          referrals: cReferrals,
          riskHistory: cRiskHistory,
          asof: targetAsof,
        });

        nextDetails[child.child_id] = {
          child,
          household: hhMap[child.household_id] || null,
          risk,
          measurements: cMeas,
          attendance: cAtt,
          thr: cThr,
          illness: cIll,
          immunisation: cImm,
          ashaNotes: cNotes,
          actions: actionsBy[child.child_id] || [],
          visits: visitsBy[child.child_id] || [],
          referrals: cReferrals,
          riskHistory: cRiskHistory,
          centreDays,
          counsellingPlays: playsBy[child.child_id] || [],
        };
        return { child, risk };
      });

    setDetailsMap(nextDetails);
    setEvaluatedChildren(evaluated.filter(({ child }) =>
      child.status !== "MIGRATED_OUT" || (isReplayActive && child.migrated_on && child.migrated_on > targetAsof),
    ));
  }, [isReplayActive]);

  const refreshFromDb = useCallback(
    async (activeSession) => {
      await ensureDbReady();
      const { pending, conflicts } = await syncQueueCounts(activeSession);
      setPendingSyncCount(pending);
      setSyncConflictCount(conflicts);
      const savedSyncTs = (await db.meta.get("last_sync_at"))?.value || null;
      setLastSyncAt(savedSyncTs);

      if (!activeSession) return;
      await migrateMaternalLocalStorage();
      const [pregnantProfiles, lactatingProfiles] = await Promise.all([
        db.pregnant_women.toArray(), db.lactating_mothers.toArray(),
      ]);
      setPregnantWomen(pregnantProfiles.length ? pregnantProfiles : activeSession.demoMode ? loadPregnantWomen() : []);
      setLactatingMothers(lactatingProfiles.length ? lactatingProfiles : activeSession.demoMode ? loadLactatingMothers() : []);

      const [
        wards,
        facilities,
        households,
        children,
        measurements,
        attendance,
        thr,
        illness,
        immunisation,
        ashaNotes,
        actions,
        visits,
        referrals,
        thrStock,
        users,
        centreDays,
        counsellingPlays,
        maternalRows,
        riskHistory,
        measurementAudits,
      ] = await Promise.all([
        db.ward.toArray(),
        db.facility.toArray(),
        db.households.toArray(),
        db.children.toArray(),
        db.measurements.toArray(),
        db.attendance.toArray(),
        db.thr.toArray(),
        db.illness.toArray(),
        db.immunisation.toArray(),
        db.asha_notes.toArray(),
        db.actions.toArray(),
        db.visits.toArray(),
        db.referrals.toArray(),
        db.thr_stock.toArray(),
        db.users.toArray(),
        db.centre_day.toArray(),
        db.counselling_plays.toArray(),
        db.maternal_beneficiaries.toArray(),
        db.risk.toArray(),
        db.measurement_audit.toArray(),
      ]);

      setMaternalBeneficiaries(
        activeSession?.wardId
          ? maternalRows.filter((m) => m.ward_id === activeSession.wardId)
          : maternalRows,
      );

      const maxRecordDate = [...measurements, ...attendance].reduce((mx, row) => {
        const dt = String(row.date || row.measured_at || "").slice(0, 10);
        return dt && dt > mx ? dt : mx;
      }, "2026-10-15");

      const rejectedReadings = new Set(measurementAudits.filter((row) => row.accepted === false).map((row) => row.meas_id));
      const nextSnapshot = {
        wards,
        facilities,
        households,
        children,
        measurements: measurements.map((row) => rejectedReadings.has(row.meas_id) ? { ...row, dq_flagged: true } : row),
        attendance,
        thr,
        illness,
        immunisation,
        ashaNotes,
        actions,
        visits,
        referrals,
        thrStock,
        users,
        centreDays,
        counsellingPlays,
        riskHistory,
      };
      setReplayEndAsof(maxRecordDate);
      setRawSnapshot(nextSnapshot);
    },
    [],
  );

  useEffect(() => {
    if (!rawSnapshot || !session) return;
    applySnapshotState(rawSnapshot, session, effectiveAsof);
  }, [rawSnapshot, session, effectiveAsof, applySnapshotState]);

  useEffect(() => {
    if (!isReplayActive || !session || replayDates.length === 0) return;
    const wardTarget = session.scope === "MUKHYA_SEVIKA" ? "ALL" : session.wardId || "ward_3";
    const key = `${wardTarget}:${replayDates[0]}:${replayDates[replayDates.length - 1]}`;
    if (lastFetchedReplayKeyRef.current === key) return;
    lastFetchedReplayKeyRef.current = key;
    let cancelled = false;
    fetchReplayFrames({
      wardId: wardTarget,
      fromDate: replayDates[0],
      toDate: replayDates[replayDates.length - 1],
      session,
    }).then((res) => {
      if (!cancelled && res?.frames) {
        setReplayServerFrames(res.frames);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isReplayActive, session, replayDates]);

  function handleExitReplay() {
    lastFetchedReplayKeyRef.current = "";
    setReplayWeekIdx(null);
    setReplayServerFrames(null);
    setSyncMessage("");
    setView((prev) =>
      prev.screen === "MEASURE" || prev.screen === "VHSND"
        ? { screen: "HOME", childId: null }
        : prev,
    );
  }

  const clearSessionAndReplay = useCallback(async ({ showLogin = false } = {}) => {
    sessionGenerationRef.current += 1;
    lastFetchedReplayKeyRef.current = "";
    setReplayWeekIdx(null);
    setReplayServerFrames(null);
    setSession(null);
    setRawSnapshot(null);
    setEvaluatedChildren([]);
    setDetailsMap({});
    setMaternalBeneficiaries([]);
    setPregnantWomen([]);
    setLactatingMothers([]);
    setWardInfo(null);
    setSectorMeta({ referrals: [], thrStock: [], users: [] });
    setShowCredentialLogin(showLogin);
    setShowOverview(false);
    setSettingsOpen(false);
    setPoochhiyeOpen(false);
    setSyncPanelOpen(false);
    setSyncAuthRequired(false);
    setPendingSyncCount(0);
    setSyncConflictCount(0);
    setView({ screen: "HOME", childId: null });
    await clearLocalSession();
  }, []);

  useEffect(() => {
    if (session?.demoMode || !session?.offlineUntil) return undefined;
    const timeout = setTimeout(() => {
      clearSessionAndReplay({ showLogin: true });
    }, Math.max(0, session.offlineUntil - Date.now()));
    return () => clearTimeout(timeout);
  }, [session?.demoMode, session?.offlineUntil, clearSessionAndReplay]);

  function handleToggleReplay() {
    if (!replayEnabled || !session) return;
    if (replayWeekIdx === null) {
      setView((prev) =>
        prev.screen === "MEASURE" || prev.screen === "VHSND"
          ? { screen: "HOME", childId: null }
          : prev,
      );
      setReplayWeekIdx(0);
    } else {
      handleExitReplay();
    }
  }

  const applySyncResult = useCallback(async (result, activeSession) => {
    setSyncMessage(result.message || "");
    if (result.authRequired) {
      const offlineAccessExpired = !activeSession.demoMode
        && (!activeSession.offlineUntil || activeSession.offlineUntil <= Date.now());
      if (result.accessRevoked || offlineAccessExpired) {
        await clearSessionAndReplay({ showLogin: true });
        return false;
      }
      setSyncAuthRequired(true);
    } else if (result.ok) {
      setSyncAuthRequired(false);
    }
    return true;
  }, [clearSessionAndReplay]);

  const resumeSession = useCallback(async () => {
    const generation = sessionGenerationRef.current;
    const offlineSession = await restoreOfflineSession();
    if (generation !== sessionGenerationRef.current) return;
    if (offlineSession) {
      await refreshFromDb(offlineSession);
      if (generation !== sessionGenerationRef.current) return;
      setSession(offlineSession);
      setShowCredentialLogin(false);
      setLoading(false);
    }
    if (!navigator.onLine) return;

    const restored = await restoreAuthenticatedSession();
    if (generation !== sessionGenerationRef.current) return;
    if (!restored) {
      if (offlineSession) await clearSessionAndReplay({ showLogin: true });
      return;
    }
    const result = await syncNow(restored);
    if (generation !== sessionGenerationRef.current) return;
    if (!await applySyncResult(result, restored)) return;
    await refreshFromDb(restored);
    if (generation !== sessionGenerationRef.current) return;
    setSession(restored);
    setShowCredentialLogin(false);
  }, [applySyncResult, clearSessionAndReplay, refreshFromDb]);

  useEffect(() => {
    try {
      for (const key of ["nk_local_pins", "nk_token", "nk_user_id"]) window.localStorage.removeItem(key);
    } catch {
      // The browser can disable storage access.
    }
    selectRememberedOfflineDatabase().then(ensureDbReady)
      .then(resumeSession)
      .catch(() => console.error("Could not restore the session"))
      .finally(() => setLoading(false));
  }, [resumeSession]);

  const handleSyncNow = useCallback(async (options) => {
    if (!session || isReplayActive) return;
    setSyncing(true);
    setSyncMessage("");
    try {
      const result = await syncNow(session, options);
      if (!await applySyncResult(result, session)) return;
      await refreshFromDb(session);
    } finally {
      setSyncing(false);
    }
  }, [session, isReplayActive, refreshFromDb, applySyncResult]);

  const refreshAndSync = useCallback(
    async (targetSession = session, { skipSync = false } = {}) => {
      if (!targetSession) return;
      await refreshFromDb(targetSession);
      if (!skipSync && !isReplayActive && navigator.onLine) {
        setSyncing(true);
        try {
          const result = await syncNow(targetSession);
          if (!await applySyncResult(result, targetSession)) return;
          await refreshFromDb(targetSession);
        } finally {
          setSyncing(false);
        }
      }
    },
    [session, isReplayActive, refreshFromDb, applySyncResult],
  );

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (session) {
        handleSyncNow();
      } else {
        resumeSession().catch(() => console.error("Could not restore the session"));
      }
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [session, handleSyncNow, resumeSession]);

  useEffect(() => {
    if (!session || !isOnline || isReplayActive || syncing || syncAuthRequired || !pendingSyncCount) return;
    // The API can recover while the browser stays online, without an "online" event.
    const retry = window.setTimeout(() => handleSyncNow(), 30_000);
    return () => window.clearTimeout(retry);
  }, [session, isOnline, isReplayActive, syncing, syncAuthRequired, pendingSyncCount, handleSyncNow]);

  async function handleLogin({ token, offlineAccess: serverAccess, ...profile }) {
    sessionGenerationRef.current += 1;
    setLoading(true);
    setSyncMessage("");
    try {
      const offlineAccess = await importOfflineAccess(serverAccess);
      const claims = await verifyOfflineAccess(offlineAccess);
      const nextSession = { ...profile, offlineUntil: claims ? claims.exp * 1000 : null };
      await unlockOfflineDatabase(nextSession, { login: true });
      if (!await saveSessionForCachedAccount(nextSession, token, offlineAccess)) {
        await loadSeedBundle({ ...nextSession, token, offlineAccess });
      }
      setSyncAuthRequired(false);
      if (navigator.onLine) {
        const result = await syncNow(nextSession);
        if (result.authRequired) throw new Error("Sign-in session was rejected");
        setSyncMessage(result.message || "");
      }
      await refreshFromDb(nextSession);
      setSession(nextSession);
      setShowCredentialLogin(false);
      setView({ screen: "HOME", childId: null });
    } finally {
      setLoading(false);
    }
  }

  async function handleDemoReset() {
    if (!session?.demoMode || isReplayActive) return;
    setLoading(true);
    try {
      lastFetchedReplayKeyRef.current = "";
      setReplayWeekIdx(null);
      const [auth, offline] = await db.meta.bulkGet(["auth_token", "offline_access"]);
      await resetDemoData({ ...session, token: auth?.value?.token, offlineAccess: offline?.value });
      setView({ screen: "HOME", childId: null });
      await refreshFromDb(session);
    } catch (err) {
      console.error("Demo reset failed");
    } finally {
      setLoading(false);
    }
  }

  function handleQuickVoiceMeasure() {
    if (isReplayActive) return;
    const topChild = [...evaluatedChildren].sort(
      (a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier],
    )[0];
    if (topChild) {
      navigateTo({ screen: "MEASURE", childId: topChild.child.child_id });
    }
  }

  const selectedDetail = view.childId ? detailsMap[view.childId] : null;
  const editedMeasurement = view.measurementId
    ? selectedDetail?.measurements.find((row) => row.meas_id === view.measurementId && !row.deleted_at)
    : null;
  const statusDotClass = !isOnline ? "dot-offline" : pendingSyncCount || syncConflictCount ? "dot-pending" : "dot-safe";
  const statusText = !isOnline
    ? t("statusOffline")
    : syncAuthRequired
      ? tr("सिंक के लिए लॉगिन करें", "Sign in to sync")
      : syncConflictCount > 0
        ? tr(`${syncConflictCount} सिंक नहीं हुए`, `${syncConflictCount} unsynced`)
        : pendingSyncCount > 0
          ? `${pendingSyncCount} ${t("statusPending")}`
          : t("statusSafe");

  const isLandingScreen = !session && !showCredentialLogin && !showOverview;
  const shellClass = isLandingScreen
    ? "shell-landing"
    : session?.scope === "MUKHYA_SEVIKA"
      ? "shell shell-supervisor"
      : "shell";

  return (
    <main className={shellClass}>
      {!isLandingScreen && (
        <header className="top-bar">
        <div className="brand-lockup flex items-center gap-3">
          <FootprintLogo size={46} className="shrink-0" />
          <div className="brand-block">
            <strong className="brand-title">{tr("नन्हा कदम", "Nanha Kadam")}</strong>
            <span className="brand-sub">
              {isReplayActive
                ? tr(`डेमो: दिनांक ${effectiveAsof}`, `Demo: Date ${effectiveAsof}`)
                : session
                  ? session.scope === "AWW"
                    ? pickName(wardInfo) || tr("वार्ड 3", "Ward 3")
                    : tr("मुख्य सेविका · 5 वार्ड", "Mukhya Sevika · 5 Wards")
                  : tr("आँगनवाड़ी सहयोग", "Anganwadi Companion")}
            </span>
          </div>
        </div>

        <div className="top-actions">
          {session && replayEnabled && (
            <button
              type="button"
              className="status-pill-btn"
              onClick={handleToggleReplay}
              style={
                isReplayActive
                  ? { background: "#FEF3C7", borderColor: "#D97706", color: "#92400E" }
                  : undefined
              }
              aria-pressed={isReplayActive}
            >
              <History size={15} aria-hidden="true" />
              <span>{isReplayActive ? tr("रीप्ले चालू", "Replay On") : tr("रीप्ले", "Replay")}</span>
            </button>
          )}
          <button
            type="button"
            className="status-pill-btn"
            onClick={toggleLang}
            aria-label={tr("Switch to English", "हिन्दी में बदलें")}
            title={tr("Switch to English", "हिन्दी में बदलें")}
          >
            <span>{lang === "hi" ? "EN" : "हिन्दी"}</span>
          </button>

          <button
            type="button"
            className="status-pill-btn"
            onClick={() => setSyncPanelOpen(true)}
          >
            <span className={`status-dot ${statusDotClass}`} aria-hidden="true" />
            <span>{statusText}</span>
          </button>

          <button
            type="button"
            className="status-pill-btn"
            onClick={() => setAboutAiOpen(true)}
            aria-label={tr("AI पारदर्शिता", "AI Transparency")}
            title={tr("AI पारदर्शिता (/about/ai)", "AI Transparency (/about/ai)")}
          >
            <Cpu size={15} aria-hidden="true" />
            <span>AI</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            aria-label={t("settingsTitle")}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings size={20} aria-hidden="true" />
          </button>

          {session && (
            <button
              type="button"
              className="status-pill-btn"
              onClick={() => clearSessionAndReplay({ showLogin: false })}
              aria-label={tr("लॉगआउट करें", "Logout")}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>{tr("लॉगआउट", "Logout")}</span>
            </button>
          )}
        </div>
      </header>
      )}

      {session?.scope === "AWW" && view.screen === "HOME" && (
        <nav className="desktop-app-nav" aria-label={tr("मुख्य नेविगेशन", "Main navigation")}>
          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "QUEUE" ? "active" : ""}`}
            aria-current={awwTab === "QUEUE" ? "page" : undefined}
            onClick={() => {
              navigateTo({ screen: "HOME", childId: null });
              setShowOverview(false);
              setAwwTab("QUEUE");
            }}
          >
            <CalendarCheck size={17} aria-hidden="true" />
            <span>{t("navToday")}</span>
          </button>

          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "HOME_VISIT" ? "active" : ""}`}
            aria-current={awwTab === "HOME_VISIT" ? "page" : undefined}
            onClick={() => {
              navigateTo({ screen: "HOME", childId: null });
              setShowOverview(false);
              setAwwTab("HOME_VISIT");
            }}
          >
            <Home size={17} aria-hidden="true" />
            <span>{t("navHomeVisit")}</span>
          </button>

          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "CENTRE" ? "active" : ""}`}
            aria-current={awwTab === "CENTRE" ? "page" : undefined}
            onClick={() => {
              navigateTo({ screen: "HOME", childId: null });
              setShowOverview(false);
              setAwwTab("CENTRE");
            }}
          >
            <Users size={17} aria-hidden="true" />
            <span>{t("navCentre")}</span>
          </button>

          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "ABHYAS" ? "active" : ""}`}
            aria-current={awwTab === "ABHYAS" ? "page" : undefined}
            onClick={() => {
              navigateTo({ screen: "HOME", childId: null });
              setShowOverview(false);
              setAwwTab("ABHYAS");
            }}
          >
            <BookOpen size={17} aria-hidden="true" />
            <span>{t("navAbhyas")}</span>
          </button>

          {canOpenPoochhiye && (
            <button type="button" className="desktop-nav-poochhiye" aria-haspopup="dialog" onClick={openPoochhiye}>
              <MessageCircle size={17} aria-hidden="true" />
              <span>{tr("पूछिए", "Poochhiye")}</span>
            </button>
          )}
        </nav>
      )}

      {isReplayActive && (
        <div
          className="card stack"
          role="region"
          aria-label={tr("महीना-2 रीप्ले नियंत्रण", "Month-2 Replay Controls")}
          style={{
            background: "#FFFBEB",
            border: "1.5px solid #D97706",
            padding: "12px 14px",
            gap: "8px",
          }}
        >
          <div className="row-between" style={{ gap: "8px" }}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#92400E", fontSize: "13px" }}>
              <Lock size={15} aria-hidden="true" />
              <span>
                {tr(
                  `डेमो: दिनांक ${effectiveAsof} · केवल देखने के लिए (बदलाव बंद)`,
                  `Demo: Date ${effectiveAsof} · Read-Only (Writes Blocked)`,
                )}
              </span>
            </strong>
            <button
              type="button"
              className="text-link-btn"
              style={{ color: "#92400E", fontSize: "13px", padding: "2px 6px" }}
              onClick={handleExitReplay}
            >
              {tr("आज पर लौटें ✕", "Exit Replay ✕")}
            </button>
          </div>
          <div className="row-between" style={{ gap: "8px", alignItems: "center" }}>
            <button
              type="button"
              className="secondary-btn"
              style={{ width: "auto", padding: "6px 10px" }}
              disabled={replayWeekIdx <= 0}
              onClick={() => setReplayWeekIdx((i) => Math.max(0, (i ?? 0) - 1))}
              aria-label={tr("पिछला सप्ताह", "Previous week")}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <input
              type="range"
              min={0}
              max={replayDates.length - 1}
              value={replayWeekIdx ?? 0}
              onChange={(e) => setReplayWeekIdx(Number(e.target.value))}
              aria-label={tr("13-सप्ताह रीप्ले स्लाइडर", "13-week replay slider")}
              style={{ flex: 1, accentColor: "#D97706" }}
            />
            <button
              type="button"
              className="secondary-btn"
              style={{ width: "auto", padding: "6px 10px" }}
              disabled={replayWeekIdx >= replayDates.length - 1}
              onClick={() => setReplayWeekIdx((i) => Math.min(replayDates.length - 1, (i ?? 0) + 1))}
              aria-label={tr("अगला सप्ताह", "Next week")}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="row-between" style={{ fontSize: "12px", color: "#78350F" }}>
            <span>
              {tr(`सप्ताह ${(replayWeekIdx ?? 0) + 1} / ${replayDates.length}`, `Week ${(replayWeekIdx ?? 0) + 1} / ${replayDates.length}`)} ·{" "}
              {replayServerFrames ? tr("सर्वर फ़्रेम लिंक", "Server frames linked") : tr("लोकल शुद्ध as-of गणना", "Local pure as-of compute")}
            </span>
            <span>{replayDates[0]} → {replayDates[replayDates.length - 1]}</span>
          </div>
        </div>
      )}

      {!isOnline && (
        <div className="offline-banner" role="status">
          {t("offlineBanner")}
        </div>
      )}

      <RouteErrorBoundary onBackToLogin={() => clearSessionAndReplay({ showLogin: true })}>
        {!session || showCredentialLogin ? (
        showOverview ? (
          <GrowingChildOverview onClose={() => setShowOverview(false)} />
        ) : showCredentialLogin ? (
          <div className="nk-login-shell">
            <button
              type="button"
              className="secondary-btn nk-login-back"
              onClick={() => setShowCredentialLogin(false)}
            >
              {session ? tr("← रिकॉर्ड पर वापस जाएँ", "← Back to records") : tr("← वापस मुख्य पृष्ठ पर", "← Back to Home")}
            </button>
            <LoginView
              onLogin={handleLogin}
              loading={loading}
              account={session}
              onOpenOverview={session ? null : () => setShowOverview(true)}
            />
          </div>
        ) : (
          <LandingPage
            loading={loading}
            onOpenCredentialLogin={() => setShowCredentialLogin(true)}
          />
        )
      ) : view.screen === "VHSND" && isFeatureEnabled("vhsnd") && !isReplayActive ? (
        <VhsndBatchView
          wardId={session?.wardId || "ward_3"}
          children={evaluatedChildren.map((e) => e.child)}
          measurements={Object.values(detailsMap).flatMap((d) => d.measurements || [])}
          actions={Object.values(detailsMap).flatMap((d) => d.actions || [])}
          attendance={Object.values(detailsMap).flatMap((d) => d.attendance || [])}
          detailsMap={detailsMap}
          households={Object.fromEntries(
            Object.values(detailsMap)
              .filter((d) => d.household)
              .map((d) => [d.household.household_id, d.household]),
          )}
          session={session}
          asof={today}
          readOnly={isReplayActive}
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
          onRefresh={() => refreshAndSync(session)}
        />
      ) : view.screen === "MATERNAL_PROFILE" && view.maternalId ? (
        <MaternalProfile
          beneficiary={maternalBeneficiaries.find((m) => m.id === view.maternalId) || null}
          wardLabel={wardInfo ? (lang === "en" ? wardInfo.name : wardInfo.name_hi || wardInfo.name) : session?.wardId}
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
        />
      ) : view.screen === "PREGNANT_DETAIL" && selectedPregnantWoman ? (
        <PregnantWomanDetail
          woman={selectedPregnantWoman}
          readOnly
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
        />
      ) : view.screen === "LACTATING_DETAIL" && selectedLactatingMother ? (
        <LactatingMotherDetail
          mother={selectedLactatingMother}
          linkedChild={
            (selectedLactatingMother.linked_child_id &&
              evaluatedChildren.find((c) => c.child.child_id === selectedLactatingMother.linked_child_id)) ||
            null
          }
          readOnly
          onSelectChild={(childId) =>
            navigateTo(
              { screen: "DETAIL", childId, motherId: null },
              {
                subjectNameEn: selectedLactatingMother.name,
                subjectNameHi: selectedLactatingMother.name_hi || selectedLactatingMother.name,
              },
            )
          }

          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
        />
      ) : view.screen === "REGISTER_CHILD" && session.scope === "AWW" && !isReplayActive ? (
        <ChildRegistration
          session={session}
          ward={wardInfo}
          onBack={navigateBack}
          onSaved={async (childId) => {
            await refreshFromDb(session);
            navigateTo({ screen: "DETAIL", childId }, {}, true);
            if (navigator.onLine) void handleSyncNow();
          }}
        />
      ) : view.screen === "DETAIL" && selectedDetail ? (
        <ChildTimeline
          {...selectedDetail}
          session={session}
          asof={appAsof}
          readOnly={isReplayActive}
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
          onEditMeasurement={(measurementId) => navigateTo({
            screen: "MEASURE", childId: selectedDetail.child.child_id, measurementId,
          })}
          onDeleteMeasurement={async (measurement) => {
            if (isReplayActive) return false;
            const deleted = await queueMeasurementDeletion(measurement, session);
            await refreshFromDb(session);
            if (deleted && navigator.onLine) void handleSyncNow();
            return deleted;
          }}
          onOpenMeasure={(childId) =>
            navigateTo(
              { screen: "MEASURE", childId },
              {
                subjectNameEn: selectedDetail.child.name,
                subjectNameHi: selectedDetail.child.name_hi || selectedDetail.child.name,
              },
            )
          }
          onOpenAction={(childId) =>
            navigateTo(
              { screen: "ACTION", childId },
              {
                subjectNameEn: selectedDetail.child.name,
                subjectNameHi: selectedDetail.child.name_hi || selectedDetail.child.name,
              },
            )
          }
          onOpenReferral={(childId) =>
            navigateTo(
              { screen: "REFERRAL", childId },
              {
                subjectNameEn: selectedDetail.child.name,
                subjectNameHi: selectedDetail.child.name_hi || selectedDetail.child.name,
              },
            )
          }
          onRefresh={() => refreshAndSync(session)}
          linkedMother={
            lactatingMothers.find((m) => m.linked_child_id === selectedDetail.child.child_id) || null
          }
          onOpenMother={(motherId) =>
            navigateTo(
              { screen: "LACTATING_DETAIL", childId: null, motherId },
              {
                subjectNameEn: selectedDetail.child.name,
                subjectNameHi: selectedDetail.child.name_hi || selectedDetail.child.name,
              },
            )
          }
        />
      ) : view.screen === "ACTION" && selectedDetail ? (
        <ActionDetail
          child={selectedDetail.child}
          household={selectedDetail.household}
          risk={selectedDetail.risk}
          actions={selectedDetail.actions}
          counsellingPlays={selectedDetail.counsellingPlays}
          session={session}
          readOnly={isReplayActive}
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
          onOpenMeasure={(childId) => navigateTo({ screen: "MEASURE", childId })}
          onOpenReferral={(childId) => navigateTo({ screen: "REFERRAL", childId })}
          onUpdated={() => refreshAndSync(session)}
        />
      ) : view.screen === "REFERRAL" && selectedDetail ? (
        <ReferralSlip
          child={selectedDetail.child}
          household={selectedDetail.household}
          wardInfo={rawSnapshot?.wards.find((ward) => ward.ward_id === selectedDetail.child.ward_id)}
          facilities={rawSnapshot?.facilities}
          risk={selectedDetail.risk}
          referrals={selectedDetail.referrals}
          readOnly={isReplayActive || selectedDetail.child.status === "MIGRATED_OUT"}
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onBack={navigateBack}
          onSaved={() => refreshAndSync(session)}
        />
      ) : view.screen === "MEASURE" && selectedDetail && !isReplayActive ? (
        view.measurementId && !editedMeasurement ? (
          <section className="card stack">
            <p role="status">{tr("यह माप अब उपलब्ध नहीं है।", "This measurement is no longer available.")}</p>
            <button type="button" className="secondary-btn" onClick={navigateBack}>{tr("वापस", "Back")}</button>
          </section>
        ) : <MeasurementForm
          key={view.measurementId || selectedDetail.child.child_id}
          child={selectedDetail.child}
          prevMeas={selectedDetail.risk.latestMeas}
          editingMeasurement={editedMeasurement}
          measurements={selectedDetail.measurements}
          riskContext={selectedDetail}
          isOnline={isOnline}
          session={session}
          readOnly={isReplayActive || selectedDetail.child.status === "MIGRATED_OUT"}
          backLabel={(() => {
            const o = getOriginLabel(
              navStack[navStack.length - 1] || {
                view: { screen: "HOME" },
                awwTab,
                awwHomeState,
                sessionScope: session?.scope,
              },
            );
            return tr(o.hi, o.en);
          })()}
          onCancel={navigateBack}
          onSaved={async () => {
            if (view.measurementId) {
              await refreshFromDb(session);
              navigateBack();
              if (navigator.onLine) void handleSyncNow();
              return;
            }
            await refreshAndSync(session);
            navigateBack();
          }}
        />
      ) : session.scope === "MUKHYA_SEVIKA" ? (
        <SupervisorDashboard
          evaluatedChildren={evaluatedChildren}
          detailsMap={detailsMap}
          referrals={sectorMeta.referrals}
          facilities={rawSnapshot?.facilities}
          thrStock={sectorMeta.thrStock}
          users={sectorMeta.users}
          session={session}
          asof={appAsof}
          readOnly={isReplayActive}
          replayFrames={replayServerFrames}
          onSelectChild={(childId) => navigateTo({ screen: "DETAIL", childId })}
          onRefresh={(opts) => refreshAndSync(session, opts)}
        />
      ) : awwTab === "ABHYAS" ? (
        <AbhyasView
          evaluatedChildren={evaluatedChildren}
          detailsMap={detailsMap}
          wardInfo={wardInfo}
          session={session}
          asof={appAsof}
          readOnly={isReplayActive}
        />
      ) : (
        <AwwHome
          evaluatedChildren={evaluatedChildren}
          maternalBeneficiaries={maternalBeneficiaries}
          detailsMap={detailsMap}
          wardInfo={wardInfo}
          session={session}
          asof={appAsof}
          readOnly={isReplayActive}
          activeTab={awwTab}
          onTabChange={(nextTab) => {
            setAwwHomeState((s) => ({ ...s, selectedCategory: null }));
            setAwwTab(nextTab);
          }}
          navState={awwHomeState}
          onNavStateChange={setAwwHomeState}
          onSelectChild={(childId) => navigateTo({ screen: "DETAIL", childId })}
          onRegisterChild={() => navigateTo({ screen: "REGISTER_CHILD", childId: null })}
          onSelectMaternal={(maternalId) => navigateTo({ screen: "MATERNAL_PROFILE", childId: null, maternalId })}
          pregnantWomen={pregnantWomen}
          onSelectPregnantWoman={(womanId) => navigateTo({ screen: "PREGNANT_DETAIL", childId: null, womanId, motherId: null })}
          lactatingMothers={lactatingMothers}
          onSelectLactatingMother={(motherId) => navigateTo({ screen: "LACTATING_DETAIL", childId: null, motherId })}
          onOpenMeasure={(childId) => navigateTo({ screen: "MEASURE", childId })}
          onOpenReferral={(childId) => navigateTo({ screen: "REFERRAL", childId })}
          onStartVhsnd={isFeatureEnabled("vhsnd") && !isReplayActive ? () => navigateTo({ screen: "VHSND", childId: null }) : null}
          onOpenPoochhiye={canOpenPoochhiye ? openPoochhiye : null}
          onRefresh={(opts) => refreshAndSync(session, opts)}
        />
      )}
      {canOpenPoochhiye && poochhiyeOpen && (
        <PoochhiyeModal
          session={session}
          wardInfo={wardInfo}
          asof={appAsof}
          readOnly={isReplayActive}
          evaluatedChildren={evaluatedChildren}
          detailsMap={detailsMap}
          onOpenChild={(childId) => navigateTo({ screen: "DETAIL", childId })}
          onClose={() => setPoochhiyeOpen(false)}
        />
      )}
      </RouteErrorBoundary>

      {session?.scope === "AWW" && view.screen === "HOME" && (
        <BottomNav
          activeTab={awwTab}
          onChange={(nextTab) => {
            navigateTo({ screen: "HOME", childId: null, womanId: null, motherId: null });
            setShowOverview(false);
            setAwwHomeState((s) => ({ ...s, selectedCategory: null }));
            setAwwTab(nextTab);
          }}
          onVoiceClick={handleQuickVoiceMeasure}
        />
      )}

      <SyncPanel
        open={syncPanelOpen}
        isOnline={isOnline}
        pendingCount={pendingSyncCount}
        conflictCount={syncConflictCount}
        lastSyncAt={lastSyncAt}
        syncing={syncing}
        syncMessage={syncMessage}
        authRequired={syncAuthRequired}
        onSignIn={() => {
          setSyncPanelOpen(false);
          setShowCredentialLogin(true);
        }}
        onRetrySync={() => handleSyncNow({ retryConflicts: true })}
        onClose={() => setSyncPanelOpen(false)}
      />

      {settingsOpen && <SettingsSheet
        open={settingsOpen}
        textSize={textSize}
        onChangeTextSize={setTextSize}
        highContrast={highContrast}
        onToggleContrast={setHighContrast}
        hasSession={Boolean(session)}
        session={session}
        loading={loading}
        readOnly={isReplayActive}
        demoMode={demoMode}
        onToggleDemoMode={session?.demoMode ? (nextVal) => {
          setDemoMode(nextVal);
          writeStorage("nk_demo_mode", nextVal ? "1" : "0");
          if (!nextVal) handleExitReplay();
        } : null}
        onDemoReset={session?.demoMode ? handleDemoReset : null}
        onFeaturesChanged={() => refreshFromDb(session)}
        onSwitchRole={() => clearSessionAndReplay({ showLogin: true })}
        onOpenAboutAi={() => setAboutAiOpen(true)}
        onClose={() => setSettingsOpen(false)}
      />}

      <AboutAiModal open={aboutAiOpen} onClose={() => setAboutAiOpen(false)} />

      {showIntro && session && (
        <FirstRunIntro
          onDone={() => {
            writeStorage("nk_intro_seen", "1");
            setShowIntro(false);
          }}
        />
      )}
    </main>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AppInner />
    </LanguageProvider>
  );
}
