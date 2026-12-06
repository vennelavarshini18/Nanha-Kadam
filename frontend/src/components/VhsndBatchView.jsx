import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, UserX } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import {
  ageDaysFromDob,
  estimateApproxWfhZ,
  evaluateChildRisk,
  validateMeasurementPlausibility,
} from "../lib/riskEngine.js";
import { getAuthToken } from "../lib/syncClient.js";
import { buildLocalDueList } from "../lib/vhsnd.js";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

export default function VhsndBatchView({
  wardId,
  children = [],
  measurements = [],
  actions = [],
  attendance = [],
  households = {},
  session = null,
  asof = "2026-10-15",
  onBack,
  onRefresh,
}) {
  const { tr, pickName } = useLang();
  const weightInputRef = useRef(null);

  const [vhsndSession, setVhsndSession] = useState(null);
  const [weighedIds, setWeighedIds] = useState(() => new Set());
  const [absentIds, setAbsentIds] = useState(() => new Set());
  const [l0FlaggedCount, setL0FlaggedCount] = useState(0);
  const [showSummary, setShowSummary] = useState(false);

  const [weightKg, setWeightKg] = useState("");
  const [lenHtCm, setLenHtCm] = useState("");
  const [muacCm, setMuacCm] = useState("");
  const [errors, setErrors] = useState([]);
  const [warnings, setWarnings] = useState([]);
  const [pendingOverride, setPendingOverride] = useState(false);
  const [statusChip, setStatusChip] = useState("");
  const [saving, setSaving] = useState(false);
  const [closedSummary, setClosedSummary] = useState(null);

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

  const currentSlot = dueList[0] || null;

  useEffect(() => {
    let cancelled = false;
    async function initSession() {
      const existing = await db.vhsnd_session
        .where("ward_id")
        .equals(wardId)
        .filter((s) => !s.ended_at && !s.deleted_at)
        .first();

      if (existing) {
        if (!cancelled) setVhsndSession(existing);
        return;
      }

      const nowIso = new Date().toISOString();
      const sessionId = createId(ID_PREFIXES.vhsnd_session);
      const syncMeta = buildSyncMeta(1);
      const newSess = {
        session_id: sessionId,
        ward_id: wardId,
        session_date: asof,
        started_at: nowIso,
        ended_at: null,
        n_due: dueList.length,
        n_measured: 0,
        n_absent: 0,
        mode: "LIVE",
        ...syncMeta,
      };
      await db.vhsnd_session.put(newSess);
      await db.sync_queue.put({
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "vhsnd_session",
        record_id: sessionId,
        operation: "INSERT",
        status: "PENDING",
        created_at: nowIso,
        ...syncMeta,
        payload: newSess,
      });

      if (navigator.onLine) {
        try {
          const token = await getAuthToken(session);
          await fetch(`${API_BASE}/api/v1/vhsnd/session`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              ward_id: wardId,
              session_date: asof,
              mode: "LIVE",
              client_uuid: newSess.client_uuid,
            }),
          });
        } catch {
          // Offline-first: Dexie outbox already queued
        }
      }

      if (!cancelled) setVhsndSession(newSess);
    }
    initSession();
    return () => {
      cancelled = true;
    };
  }, [wardId]);

  useEffect(() => {
    if (currentSlot && !showSummary && weightInputRef.current) {
      weightInputRef.current.focus();
    }
  }, [currentSlot?.child?.child_id, showSummary]);

  function resetInputs() {
    setWeightKg("");
    setLenHtCm("");
    setMuacCm("");
    setErrors([]);
    setWarnings([]);
    setPendingOverride(false);
  }

  async function handleSaveChild(e) {
    if (e) e.preventDefault();
    if (!currentSlot || saving) return;

    const ch = currentSlot.child;
    const prevMeas = currentSlot.lastMeas;
    const wt = Number(weightKg);
    const ht = Number(lenHtCm);
    const muac = muacCm.trim() === "" ? null : Number(muacCm);
    const ageDays = ageDaysFromDob(ch.dob, asof);

    const l0 = validateMeasurementPlausibility({
      weightKg: wt,
      lenHtCm: ht,
      muacCm: muac,
      ageDays,
      prevMeas,
    });

    if (l0.errors.length > 0) {
      setErrors(l0.errors);
      setWarnings([]);
      return;
    }

    if (l0.warnings.length > 0 && !pendingOverride) {
      setErrors([]);
      setWarnings(l0.warnings);
      setPendingOverride(true);
      return;
    }

    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const measId = createId(ID_PREFIXES.measurements);
      const measType = ageDays < 731 ? "LENGTH" : "HEIGHT";
      const approxZ = estimateApproxWfhZ({
        sex: ch.sex,
        ageDays,
        weightKg: Number(wt.toFixed(1)),
        lenHtCm: Number(ht.toFixed(1)),
        measType,
      });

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
        oedema: false,
        z_wfh: approxZ,
        session_id: vhsndSession?.session_id || null,
        entry_mode: "LIVE",
        is_scripted: Boolean(ch.is_scripted),
        is_practice: Boolean(ch.is_practice),
        ...buildSyncMeta(1),
      };

      const childHist = measurements.filter((m) => m.child_id === ch.child_id).concat(measRecord);
      const riskRes = evaluateChildRisk({
        child: ch,
        household: households[ch.household_id],
        measurements: childHist,
        asof,
      });
      measRecord.tier = riskRes.tier;
      measRecord.l1_class = riskRes.l1Class;

      await db.measurements.put(measRecord);
      await db.sync_queue.put({
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "measurements",
        record_id: measId,
        operation: "INSERT",
        status: "PENDING",
        created_at: nowIso,
        client_uuid: measRecord.client_uuid,
        updated_at: measRecord.updated_at,
        version: measRecord.version,
        deleted_at: null,
        payload: measRecord,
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
    if (!currentSlot || saving) return;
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
    if (!vhsndSession) return;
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
    await db.vhsnd_session.put(updated);
    await db.sync_queue.put({
      queue_id: createId(ID_PREFIXES.sync_queue),
      table: "vhsnd_session",
      record_id: updated.session_id,
      operation: "UPSERT",
      status: "PENDING",
      created_at: nowIso,
      client_uuid: updated.client_uuid,
      updated_at: nowIso,
      version: updated.version,
      deleted_at: null,
      payload: updated,
    });

    if (navigator.onLine) {
      try {
        const token = await getAuthToken(session);
        await fetch(`${API_BASE}/api/v1/vhsnd/session/${updated.session_id}/close`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ n_measured: weighedIds.size, n_absent: absentIds.size }),
        });
      } catch {
        // Offline-first: queued in Dexie outbox
      }
    }

    setClosedSummary(updated);
    if (onRefresh) await onRefresh();
  }

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="vhsnd-title">
      <div className="row-between">
        <button type="button" className="secondary-btn" onClick={onBack} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{tr("वापस", "Back")}</span>
        </button>
        {!showSummary && !closedSummary && (
          <button type="button" className="secondary-btn" onClick={() => setShowSummary(true)}>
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
      </div>

      {showSummary || !currentSlot || closedSummary ? (
        <div className="card stack">
          <h2>{tr("सत्र सारांश", "End-of-Session Summary")}</h2>
          <p className="muted">{tr("कुल नियत:", "Total due:")} {totalDueInitial}</p>
          <p className="muted">{tr("मापे गए:", "Weighed:")} {weighedIds.size}</p>
          <p className="muted">{tr("अनुपस्थित:", "Absent:")} {absentIds.size}</p>
          <p className="muted">{tr("L0 चेतावनी:", "L0 flagged:")} {l0FlaggedCount}</p>
          <p className="muted">{tr("शेष:", "Remaining:")} {dueList.length}</p>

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
              <button type="button" className="primary-btn" onClick={handleCloseSession}>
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
                : tr("नियत", "Due")}
            </span>
          </div>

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

          {errors.length > 0 && (
            <div className="action-box" role="alert" style={{ borderColor: "var(--tier-red)" }}>
              {errors.map((err, idx) => (
                <p key={idx} style={{ margin: 0, color: "var(--tier-red)" }}>{err}</p>
              ))}
            </div>
          )}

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
              disabled={saving}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              <UserX size={16} aria-hidden="true" />
              <span>{tr("अनुपस्थित", "Absent")}</span>
            </button>
            <button type="submit" className="primary-btn" disabled={saving}>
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
