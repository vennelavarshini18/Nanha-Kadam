import { useMemo, useState } from "react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, FileText, MapPin } from "lucide-react";
import { GPS_BADGE_HI, recordSoftHomeVisit } from "../lib/geoHelper.js";
import GrowthChart from "./GrowthChart.jsx";

const TIER_UI = {
  RED: { label: "तुरंत देखें", Icon: AlertTriangle },
  YELLOW: { label: "ध्यान दें", Icon: AlertCircle },
  GREEN: { label: "ठीक है", Icon: CheckCircle2 },
};

const VACC_STATUS_HI = {
  OVERDUE: "बकाया",
  PENDING: "आने वाला",
  GIVEN: "लग चुका",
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
          <span>वापस</span>
        </button>
      </div>

      <article className="hero-card">
        {risk.tier === "RED" ? (
          <span className={`tier-pill tier-${risk.tier}`}>
            <TierIcon size={15} aria-hidden="true" />
            <span>{tierInfo.label}</span>
          </span>
        ) : (
          <span className={`tier-inline tier-inline-${risk.tier}`}>
            <TierIcon size={16} aria-hidden="true" />
            <span>{tierInfo.label}</span>
          </span>
        )}
        <div>
          <h1 id="child-detail-title" className="page-title">
            {child.name_hi || child.name}
          </h1>
          <p className="muted">
            {risk.ageMonths} माह · {child.sex === "F" ? "बालिका" : "बालक"} ·{" "}
            {household?.head_name_hi || household?.head_name || "परिवार"}
          </p>
        </div>
        <p className="reason-text">{risk.reasonHi}</p>
        {risk.forecastWeeks > 0 && (
          <p className="muted" style={{ color: "var(--tier-yellow)", fontWeight: 600 }}>
            वर्तमान गति से लगभग {risk.forecastWeeks} सप्ताह में पोषण जोखिम रेखा के पास
          </p>
        )}
        <div className="action-box">
          <strong style={{ display: "block" }}>{risk.action.action_title_hi}</strong>
          <p className="muted" style={{ marginTop: "4px" }}>
            {risk.action.action_detail_hi}
          </p>
          <div className="row-between" style={{ marginTop: "6px" }}>
            {onOpenAction && (
              <button
                type="button"
                className="text-link-btn"
                style={{ paddingLeft: 0 }}
                onClick={() => onOpenAction(child.child_id)}
              >
                कार्रवाई की स्थिति देखें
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
                <span>NRC रेफरल पर्ची</span>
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
              <span>{loggingVisit ? "दर्ज हो रहा है..." : "गृह भेंट दर्ज करें"}</span>
            </button>
            {(visitBadge || latestVisit?.gps_status) && (
              <span className="info-pill">
                <MapPin size={14} aria-hidden="true" />
                <span>{visitBadge || GPS_BADGE_HI[latestVisit.gps_status] || "भेंट दर्ज"}</span>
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
          इतिहास और ग्राफ
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={detailTab === "VACCINES"}
          className={`seg-btn ${detailTab === "VACCINES" ? "active" : ""}`}
          onClick={() => setDetailTab("VACCINES")}
        >
          टीकाकरण ({overdueVaccines.length} बकाया)
        </button>
      </div>

      {detailTab === "VACCINES" ? (
        <div className="card stack">
          <h3>टीकाकरण सूची</h3>
          {sortedVaccines.length === 0 ? (
            <p className="muted">कोई टीकाकरण रिकॉर्ड उपलब्ध नहीं है।</p>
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
                      {VACC_STATUS_HI[v.status] || v.status}
                    </span>
                  </div>
                  <p className="muted" style={{ marginTop: "2px" }}>
                    नियत: {v.due || "—"} {v.given ? `· लगा: ${v.given}` : ""}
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
            <h3>संक्षिप्त संकेत</h3>
            <div className="pill-row">
              <span className="info-pill">माप: {sortedMeas.length}</span>
              <span className="info-pill">अनुपस्थिति: {recentAbsent}</span>
              <span className="info-pill">छूटा THR: {missedThr.length}</span>
              <span className="info-pill">बीमारी: {illness.length}</span>
              <span className="info-pill">बकाया टीके: {overdueVaccines.length}</span>
            </div>
          </div>

          <div className="card stack">
            <h3>वजन व वृद्धि इतिहास</h3>
            {sortedMeas.length === 0 ? (
              <p className="muted">कोई माप उपलब्ध नहीं है।</p>
            ) : (
              <div className="timeline-list">
                {sortedMeas.slice(0, 8).map((m) => (
                  <div key={m.meas_id} className="timeline-row">
                    <div className="row-between">
                      <strong>{(m.date || m.measured_at || "").slice(0, 10)}</strong>
                      <span className="muted">{m.age_months} माह</span>
                    </div>
                    <p className="muted" style={{ marginTop: "2px", color: "var(--text-high-contrast)" }}>
                      वजन {m.weight_kg} किग्रा · लंबाई {m.len_ht_cm} सेमी
                      {m.muac_cm != null ? ` · MUAC ${m.muac_cm} सेमी` : ""}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card stack">
            <h3>बीमारी, THR और आशा नोट्स</h3>
            <div className="timeline-list">
              {illness.slice(0, 4).map((ill) => (
                <div key={ill.ill_id} className="timeline-row">
                  <strong>बीमारी ({ill.start}):</strong> {ill.type} ({ill.duration_days} दिन)
                </div>
              ))}
              {missedThr.slice(0, 4).map((t) => (
                <div key={t.thr_id} className="timeline-row">
                  <strong>THR छूटा ({t.period}):</strong> {t.miss_reason || "अज्ञात"}
                </div>
              ))}
              {ashaNotes.slice(0, 4).map((n) => (
                <div key={n.note_id} className="timeline-row">
                  <strong>आशा नोट ({n.date}):</strong> {n.text_hi}
                </div>
              ))}
              {illness.length === 0 && missedThr.length === 0 && ashaNotes.length === 0 && (
                <p className="muted">कोई अतिरिक्त घटना दर्ज नहीं है।</p>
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
          नया माप दर्ज करें
        </button>
      </div>
    </section>
  );
}
