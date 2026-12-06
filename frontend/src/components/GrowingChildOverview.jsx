import { ArrowLeft, ShieldCheck } from "lucide-react";
import { useLang } from "../lib/i18n.js";

const STAGES = [
  { label_hi: "6 माह", label_en: "6 mo", h: 36, r: 9 },
  { label_hi: "12 माह", label_en: "12 mo", h: 46, r: 10 },
  { label_hi: "2 वर्ष", label_en: "2 yr", h: 58, r: 11 },
  { label_hi: "3 वर्ष", label_en: "3 yr", h: 68, r: 12 },
  { label_hi: "5 वर्ष", label_en: "5 yr", h: 80, r: 13 },
];

export default function GrowingChildOverview({ onClose }) {
  const { lang, tr } = useLang();
  return (
    <section className="stack" aria-labelledby="overview-title">
      <div>
        <button
          type="button"
          className="secondary-btn"
          onClick={onClose}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{tr("लॉगिन पर वापस", "Back to Login")}</span>
        </button>
      </div>

      <article className="hero-card">
        <h1 id="overview-title" className="page-title">
          {tr("नन्हा कदम — प्रारंभिक पोषण चेतावनी", "Nanha Kadam — Early Nutrition Warning")}
        </h1>
        <p className="reason-text">
          {tr(
            "गंभीर कुपोषण से कई सप्ताह पहले गिरावट को पहचानकर आंगनवाड़ी कार्यकर्ता को एक स्पष्ट हिंदी कदम देना।",
            "Detecting growth drift weeks before severe malnutrition and giving Anganwadi workers one clear action.",
          )}
        </p>

        {/* 5-Stage Growing Child Vector Illustration */}
        <svg
          viewBox="0 0 340 130"
          width="100%"
          height="130"
          role="img"
          aria-label={tr("6 माह से 5 वर्ष तक बच्चे के विकास के 5 चरण", "5 stages of child growth from 6 months to 5 years")}
        >
          <line x1="20" y1="104" x2="320" y2="104" stroke="#ebe6dc" strokeWidth="2" />
          {STAGES.map((st, idx) => {
            const cx = 42 + idx * 64;
            const footY = 102;
            const torsoTop = footY - st.h + st.r * 2 + 4;
            const headY = footY - st.h + st.r;
            const stageLabel = lang === "en" ? st.label_en : st.label_hi;
            return (
              <g key={stageLabel}>
                <circle cx={cx} cy={headY} r={st.r} fill="#0e6b64" opacity={0.65 + idx * 0.08} />
                <rect
                  x={cx - st.r * 0.75}
                  y={torsoTop}
                  width={st.r * 1.5}
                  height={footY - torsoTop}
                  rx="6"
                  fill="#0e6b64"
                  opacity={0.65 + idx * 0.08}
                />
                <text x={cx} y="122" textAnchor="middle" fontSize="11" fontWeight="600" fill="#17212b">
                  {stageLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </article>

      <div className="card stack">
        <h3>{tr("सुरक्षित और जिम्मेदार प्रणाली", "Safe & Responsible Design")}</h3>
        <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
          {tr(
            "1. विश्व स्वास्थ्य संगठन (WHO) नियम सुरक्षा आधार हैं — एआई जोखिम को कम नहीं कर सकता।",
            "1. WHO rules are the safety floor — AI can never lower a child's clinical risk tier.",
          )}
        </p>
        <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
          {tr(
            "2. कोई आधार संख्या या बच्चे की फोटो नहीं ली जाती; पूरा काम ऑफ़लाइन भी सुरक्षित चलता है।",
            "2. Zero Aadhaar numbers or child photos; full core workflow runs safely offline.",
          )}
        </p>
        <span className="info-pill" style={{ alignSelf: "flex-start" }}>
          <ShieldCheck size={14} aria-hidden="true" />
          <span>{tr("प्रोटोटाइप · नमूना डेटा · चिकित्सकीय निदान नहीं", "Prototype · Synthetic Data · Not a Clinical Diagnosis")}</span>
        </span>
      </div>
    </section>
  );
}
