import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, UserX } from "lucide-react";
import { useLiveQuery } from "dexie-react-hooks";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import {
  ageDaysFromDob,
  ageMonthsFromDob,
  contextualGainWarning,
  estimateApproxWfhZ,
  evaluateChildRisk,
  validateMeasurementPlausibility,
} from "../lib/riskEngine.js";
import { buildLocalDueList } from "../lib/vhsnd.js";
import { assessWeighingSession } from "../lib/vhsndWeightCheck.js";
import { recoveryHistoryRow } from "../lib/recoveryHysteresis.js";
import MeasurementIntegrityWarning from "./MeasurementIntegrityWarning.jsx";
import VhsndWeightCheck, { saveWeightCheck } from "./VhsndWeightCheck.jsx";

async function queueSession(record, operation) {
  await db.transaction("rw", db.vhsnd_session, db.sync_queue, async () => {
    await db.vhsnd_session.put(record);
    await db.sync_queue.put({
      queue_id: createId(ID_PREFIXES.sync_queue),
      table: "vhsnd_session",
      record_id: record.session_id,
      ward_id: record.ward_id,
      operation,
      status: "PENDING",
      created_at: record.updated_at,
      ...buildSyncMeta(record),
      payload: record,
    });
  });
}

export default function VhsndBatchView({
  wardId,
  children = [],
  measurements = [],
  actions = [],
  attendance = [],
  households = {},
  detailsMap = {},
  session = null,
  asof = "2026-10-15",
  readOnly = false,
  onBack,
  backLabel = null,
  onRefresh,
}) {
  const { lang, tr, pickName } = useLang();
  const weightInputRef = useRef(null);

  const [vhsndSession, setVhsndSession] = useState(null);
  const [weighedIds, setWeighedIds] = useState(() => new Set());
  const [absentIds, setAbsentIds] = useState(() => new Set());
  const [l0FlaggedCount, setL0FlaggedCount] = useState(0);
  const [showSummary, setShowSummary] = useState(false);

  const [weightKg, setWeightKg] = useState("");
  const [lenHtCm, setLenHtCm] = useState("");
  const [muacCm, setMuacCm] = useState("");
  const [oedemaObservation, setOedemaObservation] = useState(null);
  const [errors, setErrors] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [pendingOverride, setPendingOverride] = useState(false);
  const [statusChip, setStatusChip] = useState("");
  const [saving, setSaving] = useState(false);
  const [closedSummary, setClosedSummary] = useState(null);
  const [walkInQuery, setWalkInQuery] = useState("");
  const [pinnedChildId, setPinnedChildId] = useState(null);
  const [scaleLabel, setScaleLabel] = useState("");
  const [sessionError, setSessionError] = useState("");
  const [resumedCheckId, setResumedCheckId] = useState(null);
  const checkRecords = useLiveQuery(async () => {
    const rows = await db.vhsnd_weight_checks.where("ward_id").equals(wardId).toArray();
    return rows.filter((row) => !row.deleted_at);
  }, [wardId], []);
  const priorSessions = useLiveQuery(() => db.vhsnd_session.where("ward_id").equals(wardId).toArray(), [wardId], []);
  const assessment = useMemo(() => assessWeighingSession(vhsndSession, measurements), [vhsndSession, measurements]);
  const activeCheck = checkRecords.find((row) => row.session_id === vhsndSession?.session_id);
  const pendingPrior = checkRecords.filter((row) => !row.completed_by && row.session_id !== vhsndSession?.session_id);
  const resumedCheck = checkRecords.find((row) => row.session_id === resumedCheckId);
  const resumedSession = priorSessions.find((row) => row.session_id === resumedCheckId);
  const urgentChildren = new Set(measurements
    .filter((row) => !row.deleted_at && row.session_id === vhsndSession?.session_id && row.tier === "RED")
    .map((row) => row.child_id));
  for (const row of actions) {
    if (!row.deleted_at && row.tier === "RED" && ["OPEN", "ESCALATED"].includes(row.status)) urgentChildren.add(row.child_id);
  }

  const dueList = useMemo(
    () =>
      buildLocalDueList({
        children,
        measurements,
        actions,
        attendance,
        asof,
        sessionDate: vhsndSession?.session_date || asof,
        weighedChildIds: new Set([...weighedIds, ...absentIds]),
      }),
    [children, measurements, actions, attendance, asof, vhsndSession, weighedIds, absentIds],
  );

  const totalDueInitial = useMemo(
    () => dueList.length + weighedIds.size + absentIds.size,
    [dueList.length, weighedIds.size, absentIds.size],
  );

  const walkInResults = useMemo(() => {
    const q = walkInQuery.trim().toLowerCase();
    if (!q) return [];
    const doneSet = new Set([...weighedIds, ...absentIds]);
    return (children || [])
      .filter((c) => !c.deleted_at && !c.is_practice && !doneSet.has(c.child_id))
      .filter((c) => {
        const hi = (c.name_hi || "").toLowerCase();
        const en = (c.name || "").toLowerCase();
        return hi.includes(q) || en.includes(q);
      })
      .slice(0, 5);
  }, [walkInQuery, children, weighedIds, absentIds]);

  const currentSlot = useMemo(() => {
    if (pinnedChildId) {
      const inDue = dueList.find((s) => s.child.child_id === pinnedChildId);
      if (inDue) return inDue;
      const walkChild = (children || []).find((c) => c.child_id === pinnedChildId);
      if (walkChild) {
        const childMeas = (measurements || [])
          .filter((m) => m.child_id === walkChild.child_id && !m.deleted_at)
          .sort((a, b) => String(b.date || b.measured_at || "").localeCompare(String(a.date || a.measured_at || "")));
        const lastMeas = childMeas[0] || null;
        return {
          child: walkChild,
          tier: lastMeas?.tier || "GREEN",
          reason: "WALKIN",
          lastMeas,
          ageMonths: lastMeas?.age_months ?? ageMonthsFromDob(walkChild.dob, asof),
        };
      }
    }
    return dueList[0] || null;
  }, [pinnedChildId, dueList, children, measurements, asof]);
  const integrityChild = currentSlot?.child;
  const integrityContext = detailsMap[integrityChild?.child_id];
  const integrityAdvisory = integrityChild && !integrityChild.is_practice && weightKg.trim() && contextualGainWarning({
    asof, weight: Number(Number(weightKg).toFixed(1)),
    measurements: integrityContext?.measurements || measurements,
    thr: integrityContext?.thr, illness: integrityContext?.illness, childId: integrityChild.child_id,
  });

  useEffect(() => {
    let cancelled = false;
    async function initSession() {
      if (readOnly) return;
      const weighing = await db.transaction("rw", db.vhsnd_session, db.sync_queue, async () => {
        const existing = await db.vhsnd_session.where("ward_id").equals(wardId)
          .filter((row) => !row.ended_at && !row.deleted_at && row.session_date === asof).first();
        if (existing) return existing;

        const nowIso = new Date().toISOString();
        const created = {
          session_id: createId(ID_PREFIXES.vhsnd_session),
          ward_id: wardId,
          session_date: asof,
          started_at: nowIso,
          ended_at: null,
          n_due: dueList.length,
          n_measured: 0,
          n_absent: 0,
          mode: "LIVE",
          scale_label: null,
          ...buildSyncMeta({ updated_at: nowIso }),
        };
        await queueSession(created, "INSERT");
        return created;
      });
      const [recorded, absences] = await Promise.all([
        db.measurements.where("ward_id").equals(wardId)
          .filter((row) => !row.deleted_at && row.session_id === weighing.session_id).toArray(),
        db.attendance.where("ward_id").equals(wardId)
          .filter((row) => !row.deleted_at && row.date === weighing.session_date && row.present === false).toArray(),
      ]);
      if (!cancelled) {
        setVhsndSession(weighing);
        setScaleLabel(weighing.scale_label ?? "");
        setWeighedIds(new Set(recorded.map((row) => row.child_id)));
        setAbsentIds(new Set(absences.map((row) => row.child_id)));
      }
    }
    initSession().catch(() => {
      if (!cancelled) setSessionError(tr("सत्र नहीं खुला। फिर कोशिश करें।", "Could not open the session. Try again."));
    });
    return () => {
      cancelled = true;
    };
  }, [wardId, asof, readOnly]);

  async function handleSaveScale(event) {
    event.preventDefault();
    if (readOnly || saving || !vhsndSession || weighedIds.size || !scaleLabel.trim()) return;
    setSaving(true);
    setSessionError("");
    try {
      const updated = {
        ...vhsndSession,
        scale_label: scaleLabel.trim(),
        updated_at: new Date().toISOString(),
        version: vhsndSession.version + 1,
      };
      await queueSession(updated, "UPSERT");
      setVhsndSession(updated);
    } catch {
      setSessionError(tr("तराजू सहेजा नहीं गया।", "Could not save the scale."));
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (currentSlot && !showSummary && weightInputRef.current) {
      weightInputRef.current.focus();
    }
  }, [currentSlot?.child?.child_id, showSummary]);

  function resetInputs() {
    setWeightKg("");
    setLenHtCm("");
    setMuacCm("");
    setOedemaObservation(null);
    setErrors([]);
    setWarnings([]);
    setPendingOverride(false);
    setPinnedChildId(null);
    setWalkInQuery("");
  }

  async function handleSaveChild(e) {
    if (e) e.preventDefault();
    if (readOnly || !vhsndSession || !currentSlot || saving) return;

    const ch = currentSlot.child;
    const prevMeas = currentSlot.lastMeas;
    const wt = Number(weightKg);
    const ht = Number(lenHtCm);
    const muac = muacCm.trim() === "" ? null : Number(muacCm);
    const ageDays = ageDaysFromDob(ch.dob, asof);

    const l0 = validateMeasurementPlausibility(
      {
        weight_kg: wt,
        len_ht_cm: ht,
        muac_cm: muac,
      },
      prevMeas,
      currentSlot.ageMonths,
      lang,
    );

    if (l0.errors.length > 0) {
      setErrors(l0.errors);
      setWarnings([]);
      return;
    }

    if (l0.warnings.length > 0 && !pendingOverride) {
      setErrors([]);
      setWarnings(l0.warnings);
      setPendingOverride(true);
      if (typeof window !== "undefined" && "speechSynthesis" in window && prevMeas?.weight_kg != null) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(
          `वजन स्पष्ट नहीं है (पिछला वजन ${prevMeas.weight_kg} किलो था), कृपया वजन दोबारा जांचें।`,
        );
        utter.lang = "hi-IN";
        utter.rate = 0.95;
        window.speechSynthesis.speak(utter);
      }
      return;
    }

    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const measId = createId(ID_PREFIXES.measurements);
      const measType = ageDays < 731 ? "LENGTH" : "HEIGHT";
      const approxZ = estimateApproxWfhZ(
        Number(wt.toFixed(1)),
        Number(ht.toFixed(1)),
        prevMeas,
        {
          sex: ch.sex,
          ageDays,
          measType,
        },
      );

      const measRecord = {
        meas_id: measId,
        child_id: ch.child_id,
        ward_id: ch.ward_id,
        date: asof,
        measured_at: nowIso,
        age_days: ageDays,
        age_months: currentSlot.ageMonths,
        weight_kg: Number(wt.toFixed(1)),
        len_ht_cm: Number(ht.toFixed(1)),
        meas_type: measType,
        muac_cm: muac !== null ? Number(muac.toFixed(1)) : null,
        oedema: oedemaObservation?.childId === ch.child_id ? oedemaObservation.present : null,
        z_wfh: approxZ,
        session_id: vhsndSession?.session_id || null,
        entry_mode: "LIVE",
        is_scripted: Boolean(ch.is_scripted),
        is_practice: Boolean(ch.is_practice),
        ...buildSyncMeta({ updated_at: nowIso }),
      };

      const childHist = measurements.filter((m) => m.child_id === ch.child_id).concat(measRecord);
      const riskRes = evaluateChildRisk({
        ...detailsMap[ch.child_id],
        child: ch,
        household: households[ch.household_id],
        measurements: childHist,
        asof,
      });
      measRecord.tier = riskRes.tier;
      measRecord.l1_class = riskRes.l1Class;

      await db.transaction("rw", db.measurements, db.risk, db.sync_queue, async () => {
        await db.measurements.put(measRecord);
        await db.risk.put(recoveryHistoryRow(measRecord, riskRes));
        await db.sync_queue.put({
          queue_id: createId(ID_PREFIXES.sync_queue),
          table: "measurements",
          record_id: measId,
          ward_id: ch.ward_id,
          operation: "INSERT",
          status: "PENDING",
          created_at: nowIso,
          ...buildSyncMeta(measRecord),
          payload: measRecord,
        });
      });

      if (l0.warnings.length > 0) {
        setL0FlaggedCount((c) => c + 1);
      }

      setWeighedIds((prev) => new Set([...prev, ch.child_id]));
      setStatusChip(
        riskRes.tier === "RED"
          ? tr("लाल · रेफरल", "RED · Referral")
          : riskRes.tier === "YELLOW"
          ? tr("पीला · परामर्श", "YELLOW · Counsel")
          : tr("हरा · सामान्य", "GREEN · Normal"),
      );
      setTimeout(() => setStatusChip(""), 1200);
      resetInputs();
      if (onRefresh) await onRefresh();
    } finally {
      setSaving(false);
    }
  }

  async function handleMarkAbsent() {
    if (!currentSlot || !vhsndSession || readOnly || saving) return;
    setSaving(true);
    try {
      const ch = currentSlot.child;
      const nowIso = new Date().toISOString();
      const attId = createId(ID_PREFIXES.attendance);
      const syncMeta = buildSyncMeta(1);
      const attRecord = {
        child_id: ch.child_id,
        date: vhsndSession?.session_date || asof,
        attendance_id: attId,
        ward_id: ch.ward_id,
        present: false,
        hcm_taken: false,
        lethargic: false,
        ...syncMeta,
      };
      await db.attendance.put(attRecord);
      await db.sync_queue.put({
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "attendance",
        record_id: attId,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        ...syncMeta,
        payload: attRecord,
      });

      setAbsentIds((prev) => new Set([...prev, ch.child_id]));
      resetInputs();
      if (onRefresh) await onRefresh();
    } finally {
      setSaving(false);
    }
  }

  async function handleCloseSession() {
    if (!vhsndSession || readOnly || saving) return;
    setSaving(true);
    setSessionError("");
    const nowIso = new Date().toISOString();
    const updated = {
      ...vhsndSession,
      ended_at: nowIso,
      n_due: totalDueInitial,
      n_measured: weighedIds.size,
      n_absent: absentIds.size,
      updated_at: nowIso,
      version: (vhsndSession.version || 1) + 1,
    };
    try {
      if (assessment?.state === "SHIFT") await saveWeightCheck(vhsndSession, assessment);
      await queueSession(updated, "UPSERT");
      setVhsndSession(updated);
      setClosedSummary(updated);
      await onRefresh?.();
    } catch {
      setSessionError(tr("सत्र बंद नहीं हुआ। फिर कोशिश करें।", "Could not close the session. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="vhsnd-title">
      <div className="row-between">
        <button type="button" className="secondary-btn" onClick={onBack} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{backLabel || tr("वापस", "Back")}</span>
        </button>
        {!showSummary && !closedSummary && (
          <button type="button" className="secondary-btn" disabled={!vhsndSession} onClick={() => setShowSummary(true)}>
            {tr("सत्र सारांश", "Session Summary")}
          </button>
        )}
      </div>

      <div className="card stack">
        <div className="row-between">
          <h1 id="vhsnd-title" className="page-title" style={{ margin: 0 }}>
            {tr("VHSND सामूहिक वजन सत्र", "VHSND Batch Weighing")}
          </h1>
          {statusChip && <span className="tier-inline tier-inline-YELLOW">{statusChip}</span>}
        </div>
        <div className="pill-row">
          <span className="info-pill">{tr("मापे गए:", "Weighed:")} {weighedIds.size} / {totalDueInitial}</span>
          <span className="info-pill">{tr("अनुपस्थित:", "Absent:")} {absentIds.size}</span>
          <span className="info-pill">{tr("शेष:", "Remaining:")} {dueList.length}</span>
        </div>
        {vhsndSession && !closedSummary && !weighedIds.size && (
          <form className="stack" onSubmit={handleSaveScale}>
            <label className="stack">
              <span>{tr("तराजू की पहचान", "Scale label")}</span>
              <input value={scaleLabel} maxLength={32} onChange={(event) => setScaleLabel(event.target.value)} placeholder="AWC-1" />
            </label>
            <p className="muted">{tr("सत्र में एक ही तराजू इस्तेमाल करें। तराजू बदलने पर नया सत्र शुरू करें।", "Use one scale per session. Start a new session if you switch scales.")}</p>
            <button type="submit" className="secondary-btn" disabled={saving || !scaleLabel.trim() || scaleLabel.trim() === vhsndSession.scale_label}>
              {tr("तराजू सहेजें", "Save scale")}
            </button>
          </form>
        )}
        {vhsndSession?.scale_label && (weighedIds.size > 0 || closedSummary) && (
          <p className="muted">{tr("तराजू", "Scale")} {vhsndSession.scale_label}</p>
        )}
        {sessionError && <p role="alert">{sessionError}</p>}
        {!showSummary && !closedSummary && (
          <div className="stack" style={{ gap: "6px" }}>
            <input
              type="search"
              className="plain-input"
              value={walkInQuery}
              onChange={(e) => setWalkInQuery(e.target.value)}
              placeholder={tr("वॉक-इन बच्चा खोजें (नाम लिखें)...", "Search walk-in child by name...")}
              aria-label={tr("वॉक-इन बच्चा खोजें", "Search walk-in child")}
            />
            {walkInResults.length > 0 && (
              <div className="pill-row" style={{ gap: "6px", flexWrap: "wrap" }}>
                {walkInResults.map((c) => (
                  <button
                    key={c.child_id}
                    type="button"
                    className="secondary-btn"
                    style={{ width: "auto", padding: "6px 10px", fontSize: "12px" }}
                    onClick={() => {
                      setPinnedChildId(c.child_id);
                      setWalkInQuery("");
                      setErrors([]);
                      setWarnings([]);
                      setPendingOverride(false);
                    }}
                  >
                    + {pickName(c)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {urgentChildren.size > 0 && (
        <aside className="card stack" aria-label={tr("तत्काल फॉलो-अप", "Urgent follow-ups")}>
          <strong>{tr("तत्काल फॉलो-अप", "Urgent follow-ups")}</strong>
          <p>{children.filter((child) => urgentChildren.has(child.child_id)).map((child) => pickName(child)).join(", ")}</p>
        </aside>
      )}

      {vhsndSession && !readOnly && (
        <VhsndWeightCheck key={vhsndSession.session_id} session={vhsndSession} assessment={assessment}
          check={activeCheck} measurements={measurements} children={children} userId={session?.userId} onRefresh={onRefresh} />
      )}
      {!readOnly && pendingPrior.length > 0 && (
        <div className="card stack">
          <strong>{tr("पिछले सत्रों की बाकी जाँच", "Previous sessions awaiting verification")}</strong>
          {pendingPrior.map((row) => (
            <button type="button" key={row.session_id} className="secondary-btn"
              onClick={() => setResumedCheckId(row.session_id)}>
              {priorSessions.find((prior) => prior.session_id === row.session_id)?.session_date ?? row.session_id}
            </button>
          ))}
        </div>
      )}
      {!readOnly && resumedCheck && resumedSession && (
        <VhsndWeightCheck key={resumedCheckId} session={resumedSession} check={resumedCheck}
          measurements={measurements} children={children} userId={session?.userId} onRefresh={onRefresh} />
      )}

      {showSummary || !currentSlot || closedSummary ? (
        <div className="card stack">
          <h2>{tr("सत्र सारांश", "End-of-Session Summary")}</h2>
          <p className="muted">{tr("कुल नियत:", "Total due:")} {totalDueInitial}</p>
          <p className="muted">{tr("मापे गए:", "Weighed:")} {weighedIds.size}</p>
          <p className="muted">{tr("अनुपस्थित:", "Absent:")} {absentIds.size}</p>
          <p className="muted">{tr("L0 चेतावनी:", "L0 flagged:")} {l0FlaggedCount}</p>
          <p className="muted">{tr("शेष:", "Remaining:")} {dueList.length}</p>
          {assessment?.state === "INSUFFICIENT" && (
            <p className="muted">{tr("सत्र की तुलना के लिए पुराने माप कम हैं।", "Too few children have enough prior measurements for a session comparison.")}</p>
          )}
          {assessment?.state === "NO_SHIFT" && (
            <p className="muted">{tr("मापों में एक जैसा बदलाव नहीं मिला।", "No shared shift was detected.")}</p>
          )}

          {closedSummary ? (
            <div className="action-box" role="status">
              <CheckCircle2 size={18} aria-hidden="true" />{" "}
              <strong>{tr("सत्र सफलतापूर्वक बंद हुआ।", "Session closed successfully.")}</strong>
            </div>
          ) : (
            <div className="row-between" style={{ gap: "8px" }}>
              {currentSlot && (
                <button type="button" className="secondary-btn" onClick={() => setShowSummary(false)}>
                  {tr("वजन जारी रखें", "Resume Weighing")}
                </button>
              )}
              <button type="button" className="primary-btn" disabled={saving || !vhsndSession || readOnly} onClick={handleCloseSession}>
                {tr("सत्र समाप्त करें ✓", "Close Session ✓")}
              </button>
            </div>
          )}
        </div>
      ) : (
        <form className="card stack" onSubmit={handleSaveChild}>
          <div className="row-between">
            <div>
              <h2 style={{ margin: 0 }}>{pickName(currentSlot.child)}</h2>
              <p className="muted">
                {currentSlot.ageMonths} {tr("माह", "mo")} · {currentSlot.child.sex === "F" ? tr("बालिका", "Girl") : tr("बालक", "Boy")}
              </p>
            </div>
            <span className={`tier-inline tier-inline-${currentSlot.tier}`}>
              {currentSlot.reason === "RED_OPEN"
                ? tr("लाल प्राथमिकता", "RED Priority")
                : currentSlot.reason === "REMEASURE"
                ? tr("पुनः माप", "Re-measure")
                : currentSlot.reason === "WALKIN"
                ? tr("वॉक-इन", "Walk-in")
                : tr("नियत", "Due")}
            </span>
          </div>

          <p className="muted" style={{ fontSize: "12px" }}>
            {tr(
              "ऑफ़लाइन सुरक्षित: तराजू से वजन पढ़कर दर्ज करें — असामान्य अंतर पर हिंदी में पुष्टि सुनाई देगी।",
              "Works offline: enter weight/length — implausible jumps trigger a Hindi voice prompt.",
            )}
          </p>

          {currentSlot.lastMeas && (
            <p className="muted">
              {tr("पिछला माप:", "Last:")} {currentSlot.lastMeas.weight_kg} kg · {currentSlot.lastMeas.len_ht_cm} cm
              {currentSlot.lastMeas.muac_cm != null ? ` · MUAC ${currentSlot.lastMeas.muac_cm} cm` : ""}
            </p>
          )}

          <label className="stack" style={{ gap: "4px" }}>
            <span>{tr("वजन (किग्रा)", "Weight (kg)")}</span>
            <input
              ref={weightInputRef}
              type="number"
              step="0.1"
              required
              value={weightKg}
              onChange={(e) => {
                setWeightKg(e.target.value);
                setPendingOverride(false);
              }}
              placeholder="8.4"
            />
          </label>

          <label className="stack" style={{ gap: "4px" }}>
            <span>{tr("लंबाई / ऊंचाई (सेमी)", "Length / Height (cm)")}</span>
            <input
              type="number"
              step="0.1"
              required
              value={lenHtCm}
              onChange={(e) => {
                setLenHtCm(e.target.value);
                setPendingOverride(false);
              }}
              placeholder="72.0"
            />
          </label>

          {currentSlot.ageMonths >= 6 && (
            <label className="stack" style={{ gap: "4px" }}>
              <span>{tr("MUAC (सेमी, वैकल्पिक)", "MUAC (cm, optional)")}</span>
              <input
                type="number"
                step="0.1"
                value={muacCm}
                onChange={(e) => {
                  setMuacCm(e.target.value);
                  setPendingOverride(false);
                }}
                placeholder="13.2"
              />
            </label>
          )}

          <label className="stack" style={{ gap: "4px" }}>
            <span>{tr("दोनों पैरों में सूजन (ओडीमा)", "Bilateral pitting oedema")}</span>
            <select
              value={oedemaObservation?.childId === currentSlot.child.child_id
                ? String(oedemaObservation.present)
                : "null"}
              onChange={(event) => {
                const value = event.target.value;
                setOedemaObservation({
                  childId: currentSlot.child.child_id,
                  present: value === "null" ? null : value === "true",
                });
              }}
            >
              <option value="null">{tr("जाँच नहीं हुई", "Not assessed")}</option>
              <option value="false">{tr("सूजन नहीं है", "Absent")}</option>
              <option value="true">{tr("सूजन है", "Present")}</option>
            </select>
          </label>

          {errors.length > 0 && (
            <div className="action-box" role="alert" style={{ borderColor: "var(--tier-red)" }}>
              {errors.map((err, idx) => (
                <p key={idx} style={{ margin: 0, color: "var(--tier-red)" }}>{err}</p>
              ))}
            </div>
          )}

          <MeasurementIntegrityWarning warning={integrityAdvisory} />

          {warnings.length > 0 && (
            <div className="action-box" role="alert" style={{ borderColor: "var(--tier-yellow)" }}>
              {warnings.map((w, idx) => (
                <p key={idx} style={{ margin: 0 }}>{w}</p>
              ))}
            </div>
          )}

          <div className="row-between" style={{ gap: "8px", marginTop: "6px" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={handleMarkAbsent}
              disabled={saving || !vhsndSession}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              <UserX size={16} aria-hidden="true" />
              <span>{tr("अनुपस्थित", "Absent")}</span>
            </button>
            <button type="submit" className="primary-btn" disabled={saving || !vhsndSession}>
              {pendingOverride
                ? tr("हाँ, सही है — सहेजें ✓", "Yes, Confirm & Save ✓")
                : tr("सहेजें और अगला ✓", "Save & Next ✓")}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
