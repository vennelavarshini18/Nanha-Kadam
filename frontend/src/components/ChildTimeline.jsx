import { useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, FileText, MapPin } from "lucide-react";
import { GPS_BADGE_HI, recordSoftHomeVisit } from "../lib/geoHelper.js";
import { useLang } from "../lib/i18n.js";
import GrowthChart from "./GrowthChart.jsx";

const TIER_UI = {
  RED: { label_hi: "तुरंत देखें", label_en: "Urgent", Icon: AlertTriangle },
  YELLOW: { label_hi: "ध्यान दें", label_en: "Watch", Icon: AlertCircle },
  GREEN: { label_hi: "ठीक है", label_en: "Healthy", Icon: CheckCircle2 },
};

const VACC_STATUS_LABEL = {
  OVERDUE: { hi: "बकाया", en: "Overdue" },
  PENDING: { hi: "आने वाला", en: "Upcoming" },
  GIVEN: { hi: "लग चुका", en: "Given" },
};

const GPS_BADGE_EN = {
  VERIFIED: "Visit confirmed (GPS)",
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
  onBack,
  onOpenMeasure,
  onOpenAction,
  onOpenReferral,
  onRefresh,
}) {
  const { lang, tr, pickName } = useLang();
  const [detailTab, setDetailTab] = useState("HISTORY");
  const [visitBadge, setVisitBadge] = useState("");
  const [loggingVisit, setLoggingVisit] = useState(false);

  const latestVisit = useMemo(
    () =>
      [...visits].sort((a, b) =>
        String(b.actual || b.planned || "").localeCompare(String(a.actual || a.planned || "")),
      )[0] || null,
    [visits],
  );

  async function handleLogHomeVisit() {
    setLoggingVisit(true);
    try {
      const { badgeText } = await recordSoftHomeVisit({ child, household });
      setVisitBadge(badgeText);
      if (onRefresh) await onRefresh();
    } finally {
      setLoggingVisit(false);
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
    const order = { OVERDUE: 0, PENDING: 1, GIVEN: 2 };
    return [...immunisation].sort(
      (a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9),
    );
  }, [immunisation]);

  const overdueVaccines = immunisation.filter((i) => i.status === "OVERDUE");
  const missedThr = thr.filter((t) => t.collected === false);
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
          <span>{tr("वापस", "Back")}</span>
        </button>
      </div>

      <article className="hero-card">
        {risk.tier === "RED" ? (
          <span className={`tier-pill tier-${risk.tier}`}>
            <TierIcon size={15} aria-hidden="true" />
            <span>{lang === "en" ? tierInfo.label_en : tierInfo.label_hi}</span>
          </span>
        ) : (
          <span className={`tier-inline tier-inline-${risk.tier}`}>
            <TierIcon size={16} aria-hidden="true" />
            <span>{lang === "en" ? tierInfo.label_en : tierInfo.label_hi}</span>
          </span>
        )}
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
        {risk.forecastWeeks > 0 && (
          <p className="muted" style={{ color: "var(--tier-yellow)", fontWeight: 600 }}>
            {tr(
              `वर्तमान गति से लगभग ${risk.forecastWeeks} सप्ताह में पोषण जोखिम रेखा के पास`,
              `At current trend, ~${risk.forecastWeeks} weeks to malnutrition threshold`,
            )}
          </p>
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
        {risk.ageMode === "HOME_VISIT" && (
          <div className="row-between" style={{ marginTop: "4px" }}>
            <button
              type="button"
              className="secondary-btn"
              onClick={handleLogHomeVisit}
              disabled={loggingVisit}
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              <MapPin size={16} aria-hidden="true" />
              <span>{loggingVisit ? tr("दर्ज हो रहा है...", "Logging...") : tr("गृह भेंट दर्ज करें", "Log Home Visit")}</span>
            </button>
            {(visitBadge || latestVisit?.gps_status) && (
              <span className="info-pill">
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

      {detailTab === "VACCINES" ? (
        <div className="card stack">
          <h3>{tr("टीकाकरण सूची", "Immunisation Schedule")}</h3>
          {sortedVaccines.length === 0 ? (
            <p className="muted">{tr("कोई टीकाकरण रिकॉर्ड उपलब्ध नहीं है।", "No immunisation records available.")}</p>
          ) : (
            <div className="timeline-list">
              {sortedVaccines.map((v) => (
                <div key={v.imm_id || `${v.child_id}_${v.vaccine}`} className="timeline-row">
                  <div className="row-between">
                    <strong>{v.dose_name || v.vaccine}</strong>
                    <span
                      className={
                        v.status === "OVERDUE"
                          ? "tier-inline tier-inline-YELLOW"
                          : "muted"
                      }
                    >
                      {VACC_STATUS_LABEL[v.status]?.[lang] || v.status}
                    </span>
                  </div>
                  <p className="muted" style={{ marginTop: "2px" }}>
                    {tr("नियत:", "Due:")} {v.due || "—"} {v.given ? `· ${tr("लगा:", "Given:")} ${v.given}` : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <GrowthChart measurements={measurements} />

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
              {missedThr.slice(0, 4).map((t) => (
                <div key={t.thr_id} className="timeline-row">
                  <strong>{tr("THR छूटा", "Missed THR")} ({t.period}):</strong> {t.miss_reason || tr("अज्ञात", "UNKNOWN")}
                </div>
              ))}
              {ashaNotes.slice(0, 4).map((n) => (
                <div key={n.note_id} className="timeline-row">
                  <strong>{tr("आशा नोट", "ASHA Note")} ({n.date}):</strong> {n.text_hi}
                </div>
              ))}
              {illness.length === 0 && missedThr.length === 0 && ashaNotes.length === 0 && (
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
          onClick={() => onOpenMeasure(child.child_id)}
        >
          {tr("नया माप दर्ज करें", "Record New Measurement")}
        </button>
      </div>
    </section>
  );
}
