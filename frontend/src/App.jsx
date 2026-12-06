import { useCallback, useEffect, useState } from "react";
import { BookOpen, CalendarCheck, Home, LogOut, Mic, Settings, Users } from "lucide-react";
import AbhyasView from "./components/AbhyasView.jsx";
import ActionDetail from "./components/ActionDetail.jsx";
import AwwHome from "./components/AwwHome.jsx";
import BottomNav from "./components/BottomNav.jsx";
import { FootprintLogo } from "./components/BrandIllustrations.jsx";
import ChildTimeline from "./components/ChildTimeline.jsx";
import FirstRunIntro from "./components/FirstRunIntro.jsx";
import GrowingChildOverview from "./components/GrowingChildOverview.jsx";
import LandingPage from "./components/LandingPage.jsx";
import LoginView from "./components/LoginView.jsx";
import MeasurementForm from "./components/MeasurementForm.jsx";
import ReferralSlip from "./components/ReferralSlip.jsx";
import SettingsSheet from "./components/SettingsSheet.jsx";
import SupervisorDashboard from "./components/SupervisorDashboard.jsx";
import SyncPanel from "./components/SyncPanel.jsx";
import VhsndBatchView from "./components/VhsndBatchView.jsx";
import { db, ensureDbReady } from "./db/dexie.js";
import { loadSeedBundle, resetDemoData } from "./db/seed.js";
import { isFeatureEnabled } from "./lib/features.js";
import { LanguageProvider, useLang } from "./lib/i18n.js";
import { evaluateChildRisk, TIER_ORDER } from "./lib/riskEngine.js";
import { syncNow } from "./lib/syncClient.js";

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

function AppInner() {
  const { lang, toggleLang, tr, t, pickName } = useLang();
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [lastSyncAt, setLastSyncAt] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [wardInfo, setWardInfo] = useState(null);
  const [evaluatedChildren, setEvaluatedChildren] = useState([]);
  const [detailsMap, setDetailsMap] = useState({});
  const [sectorMeta, setSectorMeta] = useState({ referrals: [], thrStock: [], users: [] });
  const [appAsof, setAppAsof] = useState("2026-10-15");
  const [showOverview, setShowOverview] = useState(false);
  const [showCredentialLogin, setShowCredentialLogin] = useState(false);
  const [view, setView] = useState({ screen: "HOME", childId: null });
  const [awwTab, setAwwTab] = useState("QUEUE");

  const [settingsOpen, setSettingsOpen] = useState(false);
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

  const navigateTo = useCallback((nextView) => {
    setView(nextView);
    try {
      window.history.pushState({ view: nextView }, "");
    } catch {
      // Ignore history errors
    }
  }, []);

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
      if (event.state?.view) {
        setView(event.state.view);
      } else {
        setView({ screen: "HOME", childId: null });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [settingsOpen, syncPanelOpen]);

  const refreshFromDb = useCallback(async (activeSession) => {
    await ensureDbReady();
    const syncCount = await db.sync_queue.where("status").equals("PENDING").count();
    setPendingSyncCount(syncCount);
    const savedSyncTs = (await db.meta.get("last_sync_at"))?.value || null;
    setLastSyncAt(savedSyncTs);

    if (!activeSession) return;

    const [
      wards,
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
    ] = await Promise.all([
      db.ward.toArray(),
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
    ]);
    setSectorMeta({ referrals, thrStock, users });

    const maxRecordDate = [...measurements, ...attendance].reduce((mx, row) => {
      const dt = String(row.date || row.measured_at || "").slice(0, 10);
      return dt && dt > mx ? dt : mx;
    }, "2026-10-15");
    setAppAsof(maxRecordDate);

    const currentWard =
      wards.find((w) => w.ward_id === activeSession.wardId) || wards[0] || null;
    setWardInfo(currentWard);

    const centreDaysByWard = {};
    for (const cd of centreDays) {
      if (!cd.ward_id) continue;
      if (!centreDaysByWard[cd.ward_id]) centreDaysByWard[cd.ward_id] = [];
      centreDaysByWard[cd.ward_id].push(cd);
    }

    const hhMap = Object.fromEntries(households.map((h) => [h.household_id, h]));
    const groupByChild = (rows) => {
      const map = {};
      for (const r of rows) {
        if (!map[r.child_id]) map[r.child_id] = [];
        map[r.child_id].push(r);
      }
      return map;
    };

    const measBy = groupByChild(measurements);
    const attBy = groupByChild(attendance);
    const thrBy = groupByChild(thr);
    const illBy = groupByChild(illness);
    const immBy = groupByChild(immunisation);
    const notesBy = groupByChild(ashaNotes);
    const actionsBy = groupByChild(actions);
    const visitsBy = groupByChild(visits);
    const referralsBy = groupByChild(referrals);
    const playsBy = groupByChild(counsellingPlays);

    const nextDetails = {};
    const evaluated = children
      .filter((c) => !c.deleted_at)
      .map((child) => {
        const cMeas = measBy[child.child_id] || [];
        const cAtt = attBy[child.child_id] || [];
        const cThr = thrBy[child.child_id] || [];
        const cIll = illBy[child.child_id] || [];
        const cImm = immBy[child.child_id] || [];
        const cNotes = notesBy[child.child_id] || [];

        const risk = evaluateChildRisk({
          child,
          household: hhMap[child.household_id] || null,
          measurements: cMeas,
          attendance: cAtt,
          thr: cThr,
          illness: cIll,
          immunisation: cImm,
          centreDays: centreDaysByWard[child.ward_id] || [],
          asof: maxRecordDate,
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
          referrals: referralsBy[child.child_id] || [],
          counsellingPlays: playsBy[child.child_id] || [],
        };
        return { child, risk };
      });

    setDetailsMap(nextDetails);
    setEvaluatedChildren(evaluated);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await ensureDbReady();
        const scope = (await db.meta.get("active_scope"))?.value;
        const wardId = (await db.meta.get("active_ward_id"))?.value || null;
        const userId = (await db.meta.get("active_user_id"))?.value || null;
        const count = await db.children.count();
        if (scope && count > 0) {
          const restored = {
            scope,
            wardId: scope === "AWW" ? wardId || "ward_3" : null,
            userId: userId || undefined,
          };
          setSession(restored);
          await refreshFromDb(restored);
          if (navigator.onLine) {
            const result = await syncNow(restored);
            setSyncMessage(result.message || "");
            await refreshFromDb(restored);
          }
        }
      } catch (err) {
        console.error("Startup DB check failed:", err);
      } finally {
        setLoading(false);
      }
    })();
  }, [refreshFromDb]);

  const handleSyncNow = useCallback(async () => {
    if (!session) return;
    setSyncing(true);
    setSyncMessage("");
    try {
      const result = await syncNow(session);
      setSyncMessage(result.message || "");
      await refreshFromDb(session);
    } finally {
      setSyncing(false);
    }
  }, [session, refreshFromDb]);

  const refreshAndSync = useCallback(
    async (targetSession = session, { skipSync = false } = {}) => {
      if (!targetSession) return;
      await refreshFromDb(targetSession);
      if (!skipSync && navigator.onLine) {
        setSyncing(true);
        try {
          const result = await syncNow(targetSession);
          setSyncMessage(result.message || "");
          await refreshFromDb(targetSession);
        } finally {
          setSyncing(false);
        }
      }
    },
    [session, refreshFromDb],
  );

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (session) {
        handleSyncNow();
      }
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [session, handleSyncNow]);

  async function handleLogin({ scope, wardId, userId, token }) {
    setLoading(true);
    setSyncMessage("");
    try {
      await loadSeedBundle({ scope, wardId, userId });
      if (userId) {
        await db.meta.put({ key: "active_user_id", value: userId });
      }
      if (token && userId) {
        await db.meta.put({ key: "auth_token", value: { userId, token } });
      }
      const nextSession = { scope, wardId, userId };
      setSession(nextSession);
      setView({ screen: "HOME", childId: null });
      await refreshFromDb(nextSession);
      if (navigator.onLine) {
        const result = await syncNow(nextSession);
        setSyncMessage(result.message || "");
        await refreshFromDb(nextSession);
      }
    } catch (err) {
      console.error("Login seed load failed:", err);
    } finally {
      setLoading(false);
    }
  }

  async function handleDemoReset() {
    if (!session) return;
    setLoading(true);
    try {
      await resetDemoData(session);
      setView({ screen: "HOME", childId: null });
      await refreshFromDb(session);
    } catch (err) {
      console.error("Demo reset failed:", err);
    } finally {
      setLoading(false);
    }
  }

  function handleQuickVoiceMeasure() {
    const topChild = [...evaluatedChildren].sort(
      (a, b) => TIER_ORDER[a.risk.tier] - TIER_ORDER[b.risk.tier],
    )[0];
    if (topChild) {
      navigateTo({ screen: "MEASURE", childId: topChild.child.child_id });
    }
  }

  const selectedDetail = view.childId ? detailsMap[view.childId] : null;
  const statusDotClass = !isOnline ? "dot-offline" : pendingSyncCount > 0 ? "dot-pending" : "dot-safe";
  const statusText = !isOnline
    ? t("statusOffline")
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
        <div className="brand-lockup">
          <FootprintLogo size={30} />
          <div className="brand-block">
            <strong className="brand-title">{tr("नन्हा कदम", "Nanha Kadam")}</strong>
            <span className="brand-sub">
              {session
                ? session.scope === "AWW"
                  ? pickName(wardInfo) || tr("वार्ड 3", "Ward 3")
                  : tr("मुख्य सेविका · 5 वार्ड", "Mukhya Sevika · 5 Wards")
                : tr("आँगनवाड़ी सहयोग", "Anganwadi Companion")}
            </span>
          </div>
        </div>

        <div className="top-actions">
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
              onClick={async () => {
                try {
                  window.localStorage.removeItem("nk_token");
                  window.localStorage.removeItem("nk_user_id");
                } catch {
                  // Ignore storage errors
                }
                await db.meta.bulkDelete(["active_scope", "active_ward_id", "active_user_id", "auth_token"]);
                setSession(null);
                setShowCredentialLogin(false);
                setShowOverview(false);
                setView({ screen: "HOME", childId: null });
              }}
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
            onClick={() => setAwwTab("QUEUE")}
          >
            <CalendarCheck size={17} aria-hidden="true" />
            <span>{t("navToday")}</span>
          </button>

          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "HOME_VISIT" ? "active" : ""}`}
            aria-current={awwTab === "HOME_VISIT" ? "page" : undefined}
            onClick={() => setAwwTab("HOME_VISIT")}
          >
            <Home size={17} aria-hidden="true" />
            <span>{t("navHomeVisit")}</span>
          </button>

          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "CENTRE" ? "active" : ""}`}
            aria-current={awwTab === "CENTRE" ? "page" : undefined}
            onClick={() => setAwwTab("CENTRE")}
          >
            <Users size={17} aria-hidden="true" />
            <span>{t("navCentre")}</span>
          </button>

          <button
            type="button"
            className={`desktop-nav-btn ${awwTab === "ABHYAS" ? "active" : ""}`}
            aria-current={awwTab === "ABHYAS" ? "page" : undefined}
            onClick={() => setAwwTab("ABHYAS")}
          >
            <BookOpen size={17} aria-hidden="true" />
            <span>{t("navAbhyas")}</span>
          </button>

          <button
            type="button"
            className="desktop-nav-mic"
            onClick={handleQuickVoiceMeasure}
          >
            <Mic size={17} aria-hidden="true" />
            <span>{t("navSpeak")}</span>
          </button>
        </nav>
      )}

      {!isOnline && (
        <div className="offline-banner" role="status">
          {t("offlineBanner")}
        </div>
      )}

      {!session ? (
        showOverview ? (
          <GrowingChildOverview onClose={() => setShowOverview(false)} />
        ) : showCredentialLogin ? (
          <div className="stack">
            <button
              type="button"
              className="secondary-btn"
              style={{ alignSelf: "flex-start", width: "auto" }}
              onClick={() => setShowCredentialLogin(false)}
            >
              {tr("← वापस मुख्य पृष्ठ पर", "← Back to Home")}
            </button>
            <LoginView
              onLogin={(creds) => {
                setShowCredentialLogin(false);
                return handleLogin(creds);
              }}
              loading={loading}
              onOpenOverview={() => setShowOverview(true)}
            />
          </div>
        ) : (
          <LandingPage
            loading={loading}
            onOpenCredentialLogin={() => setShowCredentialLogin(true)}
          />
        )
      ) : view.screen === "VHSND" && isFeatureEnabled("vhsnd") ? (
        <VhsndBatchView
          wardId={session?.wardId || "ward_3"}
          children={evaluatedChildren.map((e) => e.child)}
          measurements={Object.values(detailsMap).flatMap((d) => d.measurements || [])}
          actions={Object.values(detailsMap).flatMap((d) => d.actions || [])}
          attendance={Object.values(detailsMap).flatMap((d) => d.attendance || [])}
          households={Object.fromEntries(
            Object.values(detailsMap)
              .filter((d) => d.household)
              .map((d) => [d.household.household_id, d.household]),
          )}
          session={session}
          onBack={() => navigateTo({ screen: "HOME", childId: null })}
          onRefresh={() => refreshAndSync(session)}
        />
      ) : view.screen === "DETAIL" && selectedDetail ? (
        <ChildTimeline
          {...selectedDetail}
          session={session}
          onBack={() => navigateTo({ screen: "HOME", childId: null })}
          onOpenMeasure={(childId) => navigateTo({ screen: "MEASURE", childId })}
          onOpenAction={(childId) => navigateTo({ screen: "ACTION", childId })}
          onOpenReferral={(childId) => navigateTo({ screen: "REFERRAL", childId })}
          onRefresh={() => refreshAndSync(session)}
        />
      ) : view.screen === "ACTION" && selectedDetail ? (
        <ActionDetail
          child={selectedDetail.child}
          household={selectedDetail.household}
          risk={selectedDetail.risk}
          actions={selectedDetail.actions}
          counsellingPlays={selectedDetail.counsellingPlays}
          session={session}
          onBack={() => navigateTo({ screen: "DETAIL", childId: selectedDetail.child.child_id })}
          onOpenMeasure={(childId) => navigateTo({ screen: "MEASURE", childId })}
          onOpenReferral={(childId) => navigateTo({ screen: "REFERRAL", childId })}
          onUpdated={() => refreshAndSync(session)}
        />
      ) : view.screen === "REFERRAL" && selectedDetail ? (
        <ReferralSlip
          child={selectedDetail.child}
          household={selectedDetail.household}
          wardInfo={wardInfo}
          risk={selectedDetail.risk}
          referrals={selectedDetail.referrals}
          onBack={() => navigateTo({ screen: "DETAIL", childId: selectedDetail.child.child_id })}
          onSaved={() => refreshAndSync(session)}
        />
      ) : view.screen === "MEASURE" && selectedDetail ? (
        <MeasurementForm
          child={selectedDetail.child}
          prevMeas={selectedDetail.risk.latestMeas}
          isOnline={isOnline}
          session={session}
          asof={appAsof}
          onCancel={() => navigateTo({ screen: "DETAIL", childId: selectedDetail.child.child_id })}
          onSaved={async () => {
            await refreshAndSync(session);
            navigateTo({ screen: "HOME", childId: null });
          }}
        />
      ) : session.scope === "MUKHYA_SEVIKA" ? (
        <SupervisorDashboard
          evaluatedChildren={evaluatedChildren}
          detailsMap={detailsMap}
          referrals={sectorMeta.referrals}
          thrStock={sectorMeta.thrStock}
          users={sectorMeta.users}
          session={session}
          asof={appAsof}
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
        />
      ) : (
        <AwwHome
          evaluatedChildren={evaluatedChildren}
          detailsMap={detailsMap}
          wardInfo={wardInfo}
          session={session}
          asof={appAsof}
          activeTab={awwTab}
          onTabChange={setAwwTab}
          onSelectChild={(childId) => navigateTo({ screen: "DETAIL", childId })}
          onOpenMeasure={(childId) => navigateTo({ screen: "MEASURE", childId })}
          onOpenReferral={(childId) => navigateTo({ screen: "REFERRAL", childId })}
          onStartVhsnd={isFeatureEnabled("vhsnd") ? () => navigateTo({ screen: "VHSND", childId: null }) : null}
          onRefresh={(opts) => refreshAndSync(session, opts)}
        />
      )}

      {session?.scope === "AWW" && view.screen === "HOME" && (
        <BottomNav
          activeTab={awwTab}
          onChange={(nextTab) => setAwwTab(nextTab)}
          onVoiceClick={handleQuickVoiceMeasure}
        />
      )}

      <SyncPanel
        open={syncPanelOpen}
        isOnline={isOnline}
        pendingCount={pendingSyncCount}
        lastSyncAt={lastSyncAt}
        syncing={syncing}
        syncMessage={syncMessage}
        onRetrySync={handleSyncNow}
        onClose={() => setSyncPanelOpen(false)}
      />

      <SettingsSheet
        open={settingsOpen}
        textSize={textSize}
        onChangeTextSize={setTextSize}
        highContrast={highContrast}
        onToggleContrast={setHighContrast}
        hasSession={Boolean(session)}
        userId={session?.userId}
        loading={loading}
        onDemoReset={handleDemoReset}
        onFeaturesChanged={() => refreshFromDb(session)}
        onSwitchRole={async () => {
          try {
            window.localStorage.removeItem("nk_token");
            window.localStorage.removeItem("nk_user_id");
          } catch {
            // Ignore storage errors
          }
          await db.meta.bulkDelete(["active_scope", "active_ward_id", "active_user_id", "auth_token"]);
          setSession(null);
          setView({ screen: "HOME", childId: null });
          setShowCredentialLogin(true);
        }}
        onClose={() => setSettingsOpen(false)}
      />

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
