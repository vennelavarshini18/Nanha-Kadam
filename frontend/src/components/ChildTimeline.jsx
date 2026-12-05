import { useMemo } from "react";
import { AlertCircle, AlertTriangle, ArrowLeft, CheckCircle2, Printer, Share2 } from "lucide-react";

const TIER_UI = {
  RED: { label: "तुरंत देखें", Icon: AlertTriangle },
  YELLOW: { label: "ध्यान दें", Icon: AlertCircle },
  GREEN: { label: "ठीक है", Icon: CheckCircle2 },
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
  onBack,
  onOpenMeasure,
}) {
  const sortedMeas = useMemo(
    () =>
      [...measurements].sort((a, b) =>
        String(b.measured_at || b.date || "").localeCompare(String(a.measured_at || a.date || "")),
      ),
    [measurements],
  );

  const overdueVaccines = immunisation.filter((i) => i.status === "OVERDUE");
  const missedThr = thr.filter((t) => t.collected === false);
  const recentAbsent = attendance.filter((a) => a.present === false).length;
  const tierInfo = TIER_UI[risk.tier] || TIER_UI.GREEN;
  const TierIcon = tierInfo.Icon;

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="child-detail-title">
      <div>
        <button type="button" className="secondary-btn" onClick={onBack} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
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
        <div className="action-box">
          <strong style={{ display: "block" }}>{risk.action.action_title_hi}</strong>
          <p className="muted" style={{ marginTop: "4px" }}>
            {risk.action.action_detail_hi}
          </p>
        </div>

        {(risk.tier === "RED" || risk.tier === "YELLOW") && (
          <div className="pill-row" style={{ marginTop: "6px" }}>
            <button
              type="button"
              className="secondary-btn"
              style={{ width: "auto", padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
              onClick={() => window.print()}
            >
              <Printer size={15} aria-hidden="true" />
              <span>रेफरल पर्ची (Print/PDF)</span>
            </button>
            <a
              className="secondary-btn"
              style={{ width: "auto", padding: "8px 12px", display: "inline-flex", alignItems: "center", gap: "6px", textDecoration: "none" }}
              href={`https://wa.me/?text=${encodeURIComponent(`नन्हा कदम सूचना: ${child.name_hi || child.name} (${risk.ageMonths} माह) — ${risk.reasonHi}। सलाह: ${risk.action.action_title_hi}`)}`}
              target="_blank"
              rel="noreferrer"
            >
              <Share2 size={15} aria-hidden="true" />
              <span>WhatsApp साझा करें</span>
            </a>
          </div>
        )}
      </article>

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
