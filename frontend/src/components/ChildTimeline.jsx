import { useMemo, useState } from "react";
import { NextVisit } from "./FieldFollowups.jsx";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, FileText, MapPin, SlidersHorizontal } from "lucide-react";
import { isFeatureEnabled } from "../lib/features.js";
import { GPS_BADGE_HI, recordSoftHomeVisit, updateHouseholdPin } from "../lib/geoHelper.js";
import { useLang } from "../lib/i18n.js";
import { computeWhatIfSimulation } from "../lib/stretchFeatures.js";
import { evaluateChildSchedule, isVaccinesEnabled, recordChildVaccine } from "../lib/vaccines.js";
import GrowthChart from "./GrowthChart.jsx";
import LocalFoodCard from "./LocalFoodCard.jsx";
import { TierBadge } from "../ui/Primitives.jsx";

const TIER_UI = {
  RED: { label_hi: "तुरंत देखें", label_en: "Urgent", Icon: AlertTriangle },
  YELLOW: { label_hi: "ध्यान दें", label_en: "Watch", Icon: AlertCircle },
  GREEN: { label_hi: "ठीक है", label_en: "Healthy", Icon: CheckCircle2 },
};

const VACC_STATUS_LABEL = {
  OVERDUE: { hi: "बकाया", en: "Overdue", cls: "tier-inline tier-inline-RED" },
  DUE: { hi: "नियत", en: "Due", cls: "tier-inline tier-inline-YELLOW" },
  UPCOMING: { hi: "आने वाला", en: "Upcoming", cls: "info-pill" },
  GIVEN: { hi: "लग चुका", en: "Given", cls: "tier-inline tier-inline-GREEN" },
  UNKNOWN: { hi: "? · अज्ञात", en: "? · Unknown", cls: "info-pill" },
};

const GPS_BADGE_EN = {
  VERIFIED: "✓ Visit confirmed",
  NEAR: "Visit logged (nearby)",
  WEAK: "Visit logged (weak GPS)",
  UNVERIFIED: "Visit logged (offline)",
};

export default function ChildTimeline({
  child,
  household,
  risk,
  measurements,
  attendance,
  thr,
  illness,
  immunisation,
  ashaNotes,
  visits = [],
  actions = [],
  session = null,
  asof = "2026-10-15",
  readOnly = false,
  onBack,
  backLabel = null,
  onOpenMeasure,
  onOpenAction,
  onOpenReferral,
  onRefresh,
  linkedMother = null,
  onOpenMother = null,
}) {
  const { lang, tr, pickName } = useLang();
  const vaccinesEnabled = isVaccinesEnabled();
  const [detailTab, setDetailTab] = useState("HISTORY");
  const [visitBadge, setVisitBadge] = useState("");
  const [loggingVisit, setLoggingVisit] = useState(false);
  const [updatingPin, setUpdatingPin] = useState(false);
  const [editingDoseCode, setEditingDoseCode] = useState(null);
  const [markDate, setMarkDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [markSource, setMarkSource] = useState("CARD");
  const [savingVaccine, setSavingVaccine] = useState(false);
  const whatIfEnabled = isFeatureEnabled("whatif", false);
  const [whatIfChanges, setWhatIfChanges] = useState({
    thrCollected: false,
    attendanceImproved: false,
    vaccinesUpToDate: false,
    illnessPrevented: false,
  });
  const whatIfResult = useMemo(
    () => (whatIfEnabled && risk?.l3Features ? computeWhatIfSimulation(risk, whatIfChanges) : null),
    [whatIfEnabled, risk, whatIfChanges],
  );

  const latestVisit = useMemo(
    () =>
      [...visits].sort((a, b) =>
        String(b.actual || b.planned || "").localeCompare(String(a.actual || a.planned || "")),
      )[0] || null,
    [visits],
  );

  async function handleLogHomeVisit() {
    if (readOnly) return;
    setLoggingVisit(true);
    try {
      const { badgeText } = await recordSoftHomeVisit({ child, household, userId: session?.userId });
      setVisitBadge(badgeText);
      if (onRefresh) await onRefresh();
    } finally {
      setLoggingVisit(false);
    }
  }

  async function handleUpdatePin() {
    if (readOnly || !household || updatingPin) return;
    setUpdatingPin(true);
    try {
      const res = await updateHouseholdPin(household);
      setVisitBadge(res.message_hi);
      if (res.ok && onRefresh) await onRefresh({ skipSync: true });
    } finally {
      setUpdatingPin(false);
    }
  }

  const sortedMeas = useMemo(
    () =>
      [...measurements].sort((a, b) =>
        String(b.measured_at || b.date || "").localeCompare(String(a.measured_at || a.date || "")),
      ),
    [measurements],
  );

  const sortedVaccines = useMemo(() => {
    if (!vaccinesEnabled) return [];
    const evaluated = evaluateChildSchedule({
      dob: child.dob,
      records: immunisation,
      asof,
    });
    const order = { OVERDUE: 0, DUE: 1, UNKNOWN: 2, UPCOMING: 3, GIVEN: 4 };
    return [...evaluated].sort(
      (a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9),
    );
  }, [child.dob, immunisation, vaccinesEnabled, asof]);

  const overdueVaccines = sortedVaccines.filter((i) => i.status === "OVERDUE");

  async function handleSaveVaccine(dose) {
    if (readOnly) return;
    setSavingVaccine(true);
    try {
      await recordChildVaccine({
        child,
        dose,
        givenDate: markDate,
        source: markSource,
        session,
      });
      setEditingDoseCode(null);
      if (onRefresh) await onRefresh();
    } finally {
      setSavingVaccine(false);
    }
  }
  const missedThr = thr.filter((t) => t.collected === false);
  const recentRations = [...thr].sort((a, b) => b.period.localeCompare(a.period)).slice(0, 4);
  const recentAbsent = attendance.filter((a) => a.present === false).length;
  const tierInfo = TIER_UI[risk.tier] || TIER_UI.GREEN;
  const TierIcon = tierInfo.Icon;

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="child-detail-title">
      <div>
        <button
          type="button"
          className="secondary-btn"
          onClick={onBack}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{backLabel || tr("वापस", "Back")}</span>
        </button>
        {linkedMother && onOpenMother && (
          <button
            type="button"
            onClick={() => onOpenMother(linkedMother.id)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#F3E8FA] border border-[#C084FC] text-[#5E3A73] text-xs font-bold px-3.5 py-2 cursor-pointer hover:bg-[#E9D5FF] transition"
          >
            <span>
              {tr("माँ प्रोफ़ाइल:", "Mother Profile:")}{" "}
              {lang === "hi" && linkedMother.name_hi ? linkedMother.name_hi : linkedMother.name}
            </span>
          </button>
        )}
      </div>

      <article className={`hero-card hero-accent-${risk.tier}`}>
        <TierBadge
          tier={risk.tier}
          label={lang === "en" ? tierInfo.label_en : tierInfo.label_hi}
          Icon={TierIcon}
          solid={risk.tier === "RED"}
        />
        <div>
          <h1 id="child-detail-title" className="page-title">
            {pickName(child)}
          </h1>
          <p className="muted">
            {risk.ageMonths} {tr("माह", "mo")} · {child.sex === "F" ? tr("बालिका", "Girl") : tr("बालक", "Boy")} ·{" "}
            {lang === "en"
              ? household?.head_name || household?.head_name_hi || "Household"
              : household?.head_name_hi || household?.head_name || "परिवार"}
          </p>
        </div>
        <p className="reason-text">{lang === "en" ? risk.reasonEn : risk.reasonHi}</p>
        {isFeatureEnabled("forecast") && risk.forecast && (
          <div className="action-box" style={{ borderColor: "var(--tier-yellow)" }}>
            <strong style={{ color: "var(--tier-yellow)" }}>
              {tr(
                `वर्तमान गति से लगभग ${risk.forecast.weeksLow}–${risk.forecast.weeksHigh} सप्ताह में ${risk.forecast.target} रेखा के पास`,
                `At current trend, ~${risk.forecast.weeksLow}–${risk.forecast.weeksHigh} weeks to ${risk.forecast.target} threshold`,
              )}
            </strong>
            <p className="muted" style={{ marginTop: "2px", fontSize: "12px" }}>
              {tr("अनुमान, गारंटी नहीं", "Estimate, not a guarantee")}
              {risk.kalman
                ? ` · ${tr("फ़िल्टर्ड WHZ", "Filtered WHZ")} ${Number(risk.kalman.z_filtered).toFixed(2)}`
                : ""}
              {risk.p30Interval && risk.tier !== "GREEN"
                ? ` · ${tr("90% विश्वसनीय सीमा", "90% Conformal CI")}: ${Math.round(risk.p30Interval.low * 100)}–${Math.round(risk.p30Interval.high * 100)}%`
                : ""}
            </p>
          </div>
        )}
        <div className="action-box">
          <strong style={{ display: "block" }}>
            {lang === "en" ? risk.action.action_title_en : risk.action.action_title_hi}
          </strong>
          <p className="muted" style={{ marginTop: "4px" }}>
            {lang === "en" ? risk.action.action_detail_en : risk.action.action_detail_hi}
          </p>
          <div className="row-between" style={{ marginTop: "6px" }}>
            {onOpenAction && (
              <button
                type="button"
                className="text-link-btn"
                style={{ paddingLeft: 0 }}
                onClick={() => onOpenAction(child.child_id)}
              >
                {tr("कार्रवाई की स्थिति देखें", "View Action Status")}
              </button>
            )}
            {(risk.tier === "RED" || risk.action?.requires_referral) && onOpenReferral && (
              <button
                type="button"
                className="text-link-btn"
                style={{ display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--tier-red)" }}
                onClick={() => onOpenReferral(child.child_id)}
              >
                <FileText size={15} aria-hidden="true" />
                <span>{tr("NRC रेफरल पर्ची", "NRC Referral Slip")}</span>
              </button>
            )}
          </div>
        </div>
        {risk.ageMode === "HOME_VISIT" && session?.scope === "AWW" && !readOnly && (
          <NextVisit key={child.child_id} {...{ child, visits, measurements, actions, session, onRefresh }} />
        )}
        {risk.ageMode === "HOME_VISIT" && (
          <div className="row-between" style={{ marginTop: "4px", gap: "8px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={handleLogHomeVisit}
              disabled={readOnly || loggingVisit}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              <MapPin size={16} aria-hidden="true" />
              <span>{loggingVisit ? tr("दर्ज हो रहा है...", "Logging...") : tr("गृह भेंट दर्ज करें", "Log Home Visit")}</span>
            </button>
            {isFeatureEnabled("gps", true) && household && (
              <button
                type="button"
                className="text-link-btn"
                onClick={handleUpdatePin}
                disabled={readOnly || updatingPin}
                style={{ fontSize: "13px" }}
              >
                {updatingPin ? tr("पिन सहेज रहे हैं...", "Updating pin...") : tr("पिन बदलें", "Update Pin")}
              </button>
            )}
            {(visitBadge || latestVisit?.gps_status) && (
              <span
                className="nk-tier-badge"
                style={{
                  background: "#E6ECE8",
                  borderColor: "#C5D3CA",
                  color: "#2F483B",
                }}
              >
                <MapPin size={14} aria-hidden="true" />
                <span>
                  {lang === "en"
                    ? GPS_BADGE_EN[latestVisit?.gps_status] || "Visit logged"
                    : visitBadge || GPS_BADGE_HI[latestVisit?.gps_status] || "भेंट दर्ज"}
                </span>
              </span>
            )}
          </div>
        )}
      </article>

      {vaccinesEnabled && (
        <div className="segmented-bar" style={{ gridTemplateColumns: "repeat(2, 1fr)" }} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={detailTab === "HISTORY"}
            className={`seg-btn ${detailTab === "HISTORY" ? "active" : ""}`}
            onClick={() => setDetailTab("HISTORY")}
          >
            {tr("इतिहास और ग्राफ", "History & Chart")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={detailTab === "VACCINES"}
            className={`seg-btn ${detailTab === "VACCINES" ? "active" : ""}`}
            onClick={() => setDetailTab("VACCINES")}
          >
            {tr(`टीकाकरण (${overdueVaccines.length} बकाया)`, `Vaccines (${overdueVaccines.length} overdue)`)}
          </button>
        </div>
      )}

      {vaccinesEnabled && detailTab === "VACCINES" ? (
        <div className="card stack">
          <h3>{tr("टीकाकरण सूची", "Immunisation Schedule")}</h3>
          {overdueVaccines.length > 0 && (
            <div className="action-box" role="note">
              <strong>{tr("ANM / आशा समन्वय", "ANM / ASHA Coordination")}</strong>
              <p className="muted" style={{ marginTop: "4px" }}>
                {tr(
                  "ANM/आशा से टीका तिथि तय करें। परिवार को अगले VHSND में लाने को कहें।",
                  "Coordinate with ANM/ASHA to schedule overdue vaccines at the next VHSND.",
                )}
              </p>
            </div>
          )}
          {sortedVaccines.length === 0 ? (
            <p className="muted">{tr("कोई टीकाकरण रिकॉर्ड उपलब्ध नहीं है।", "No immunisation records available.")}</p>
          ) : (
            <div className="timeline-list">
              {sortedVaccines.map((v) => {
                const badge = VACC_STATUS_LABEL[v.status] || { hi: v.status, en: v.status, cls: "info-pill" };
                const isEditing = editingDoseCode === v.dose_code;
                return (
                  <div key={v.imm_id || v.dose_code} className="timeline-row">
                    <div className="row-between">
                      <div>
                        <strong>{lang === "en" ? v.vaccine_name : v.name_hi}</strong>
                        {v.source === "WORKER_REPORT" && (
                          <span className="muted" style={{ marginLeft: "6px", fontSize: "12px" }}>
                            ({tr("असत्यापित", "unverified")})
                          </span>
                        )}
                      </div>
                      <span className={badge.cls}>
                        {badge[lang] || v.status}
                      </span>
                    </div>
                    <p className="muted" style={{ marginTop: "2px" }}>
                      {tr("नियत:", "Due:")} {v.due_date || "—"}
                      {v.given_date ? ` · ${tr("लगा:", "Given:")} ${v.given_date}` : ""}
                      {v.status === "UNKNOWN" && (
                        <span> · {tr("टीकाकरण कार्ड देखें", "Check immunisation card")}</span>
                      )}
                    </p>
                    {v.status !== "GIVEN" && !isEditing && !readOnly && (
                      <button
                        type="button"
                        className="text-link-btn"
                        style={{ paddingLeft: 0, marginTop: "4px" }}
                        onClick={() => {
                          setEditingDoseCode(v.dose_code);
                          setMarkDate(new Date().toISOString().slice(0, 10));
                        }}
                      >
                        {tr("टीका लगा ✓ दर्ज करें", "Mark Given ✓")}
                      </button>
                    )}
                    {isEditing && (
                      <div className="stack" style={{ marginTop: "8px", gap: "8px" }}>
                        <div className="row-between" style={{ gap: "8px" }}>
                          <input
                            type="date"
                            className="plain-input"
                            max={new Date().toISOString().slice(0, 10)}
                            value={markDate}
                            onChange={(e) => setMarkDate(e.target.value)}
                            aria-label={tr("टीकाकरण तिथि", "Vaccination date")}
                          />
                          <select
                            className="plain-input"
                            value={markSource}
                            onChange={(e) => setMarkSource(e.target.value)}
                            aria-label={tr("स्रोत", "Source")}
                          >
                            <option value="CARD">{tr("टीका कार्ड", "Card")}</option>
                            <option value="ASHA">{tr("आशा", "ASHA")}</option>
                            <option value="ANM">{tr("ANM", "ANM")}</option>
                            <option value="WORKER_REPORT">{tr("माँ ने बताया", "Parent says")}</option>
                          </select>
                        </div>
                        <div className="row-between" style={{ gap: "8px" }}>
                          <button
                            type="button"
                            className="primary-btn"
                            disabled={savingVaccine}
                            onClick={() => handleSaveVaccine(v)}
                          >
                            {savingVaccine ? tr("सहेजा जा रहा है...", "Saving...") : tr("सहेजें", "Save")}
                          </button>
                          <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => setEditingDoseCode(null)}
                          >
                            {tr("रद्द करें", "Cancel")}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
          <GrowthChart
            measurements={measurements}
            forecast={risk.forecast}
            kalman={risk.kalman}
            asof={asof}
          />

          <LocalFoodCard ageMonths={risk.ageMonths} trigger={risk.trigger} />

          {whatIfResult && (
            <div className="card stack" aria-label={tr("क्या-होगा सिम्युलेटर (F14)", "What-If Simulator")}>
              <div className="row-between">
                <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  <SlidersHorizontal size={16} color="var(--brand-primary)" aria-hidden="true" />
                  <span>{tr("अगर अगले 4 सप्ताह में (F14):", "What If Over Next 4 Weeks:")}</span>
                </strong>
                <span className="tier-inline tier-inline-GREEN">
                  {lang === "en" ? whatIfResult.label_en : whatIfResult.label_hi}
                </span>
              </div>
              <div className="pill-row" style={{ gap: "8px", flexWrap: "wrap" }}>
                {[
                  { key: "thrCollected", label: tr("पूरा THR राशन मिले", "Full THR collected") },
                  { key: "attendanceImproved", label: tr("नियमित केंद्र उपस्थिति", "Regular AWC meals") },
                  { key: "vaccinesUpToDate", label: tr("टीकाकरण पूरा हो", "Vaccines updated") },
                  { key: "illnessPrevented", label: tr("संक्रमण से बचाव", "Illness-free month") },
                ].map((opt) => (
                  <label key={opt.key} className="checkbox-row" style={{ fontSize: "13px" }}>
                    <input
                      type="checkbox"
                      checked={Boolean(whatIfChanges[opt.key])}
                      onChange={(e) =>
                        setWhatIfChanges((prev) => ({ ...prev, [opt.key]: e.target.checked }))
                      }
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
              <p className="muted" style={{ fontSize: "12px" }}>
                {tr("जोखिम घटने की संभावना:", "Estimated risk direction:")}{" "}
                <strong>{lang === "en" ? whatIfResult.label_en : whatIfResult.label_hi}</strong> ·{" "}
                {tr(whatIfResult.disclaimer_hi, whatIfResult.disclaimer_en)}
              </p>
            </div>
          )}

          <div className="card stack">
            <h3>{tr("संक्षिप्त संकेत", "Signal Summary")}</h3>
            <div className="pill-row">
              <span className="info-pill">{tr("माप:", "Measurements:")} {sortedMeas.length}</span>
              <span className="info-pill">{tr("अनुपस्थिति:", "Absences:")} {recentAbsent}</span>
              <span className="info-pill">{tr("छूटा THR:", "Missed THR:")} {missedThr.length}</span>
              <span className="info-pill">{tr("बीमारी:", "Illness:")} {illness.length}</span>
              <span className="info-pill">{tr("बकाया टीके:", "Overdue Vaccines:")} {overdueVaccines.length}</span>
            </div>
          </div>

          <div className="card stack">
            <h3>{tr("वजन व वृद्धि इतिहास", "Weight & Growth History")}</h3>
            {sortedMeas.length === 0 ? (
              <p className="muted">{tr("कोई माप उपलब्ध नहीं है।", "No measurements available.")}</p>
            ) : (
              <div className="timeline-list">
                {sortedMeas.slice(0, 8).map((m) => (
                  <div key={m.meas_id} className="timeline-row">
                    <div className="row-between">
                      <strong>{(m.date || m.measured_at || "").slice(0, 10)}</strong>
                      <span className="muted">{m.age_months} {tr("माह", "mo")}</span>
                    </div>
                    <p className="muted" style={{ marginTop: "2px", color: "var(--text-high-contrast)" }}>
                      {tr("वजन", "Weight")} {m.weight_kg} {tr("किग्रा", "kg")} · {tr("लंबाई", "Len/Ht")} {m.len_ht_cm} {tr("सेमी", "cm")}
                      {m.muac_cm != null ? ` · MUAC ${m.muac_cm} ${tr("सेमी", "cm")}` : ""}
                    </p>
                    {m.entry_mode === "LIVE" && (
                      <p className="muted">
                        {m.oedema === true
                          ? tr("दोनों पैरों में सूजन दर्ज है", "Bilateral pitting oedema recorded")
                          : m.oedema === false
                            ? tr("दोनों पैरों में सूजन नहीं है", "Bilateral pitting oedema absent")
                            : tr("पैरों में सूजन की जाँच नहीं हुई", "Oedema not assessed")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card stack">
            <h3>{tr("बीमारी, THR और आशा नोट्स", "Illness, THR & ASHA Notes")}</h3>
            <div className="timeline-list">
              {illness.slice(0, 4).map((ill) => (
                <div key={ill.ill_id} className="timeline-row">
                  <strong>{tr("बीमारी", "Illness")} ({ill.start}):</strong> {ill.type} ({ill.duration_days} {tr("दिन", "days")})
                </div>
              ))}
              {recentRations.map((t) => (
                <div key={t.thr_id || t.period} className="timeline-row">
                  <strong>
                    {t.collected ? tr("THR लिया गया", "THR collected") : tr("THR छूटा", "Missed THR")} ({t.period})
                  </strong>
                  {t.collected
                    ? (t.collected_on && ` · ${t.collected_on}`)
                    : ` · ${t.miss_reason || tr("अज्ञात", "UNKNOWN")}`}
                </div>
              ))}
              {ashaNotes.slice(0, 4).map((n) => (
                <div key={n.note_id} className="timeline-row">
                  <strong>{tr("आशा नोट", "ASHA Note")} ({n.date}):</strong> {n.text_hi}
                </div>
              ))}
              {illness.length === 0 && recentRations.length === 0 && ashaNotes.length === 0 && (
                <p className="muted">{tr("कोई अतिरिक्त घटना दर्ज नहीं है।", "No additional events recorded.")}</p>
              )}
            </div>
          </div>
        </>
      )}

      <div className="sticky-bar">
        <button
          type="button"
          className="primary-btn"
          disabled={readOnly}
          onClick={() => onOpenMeasure(child.child_id)}
        >
          {readOnly ? tr("रीप्ले मोड में नया माप बंद है", "Read-Only in Replay Mode") : tr("नया माप दर्ज करें", "Record New Measurement")}
        </button>
      </div>
    </section>
  );
}
