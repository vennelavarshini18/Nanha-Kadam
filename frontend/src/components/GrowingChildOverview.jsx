import { ArrowLeft, ShieldCheck } from "lucide-react";

const STAGES = [
  { label: "6 माह", h: 36, r: 9 },
  { label: "12 माह", h: 46, r: 10 },
  { label: "2 वर्ष", h: 58, r: 11 },
  { label: "3 वर्ष", h: 68, r: 12 },
  { label: "5 वर्ष", h: 80, r: 13 },
];

export default function GrowingChildOverview({ onClose }) {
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
          <span>लॉगिन पर वापस</span>
        </button>
      </div>

      <article className="hero-card">
        <h1 id="overview-title" className="page-title">
          नन्हा कदम — प्रारंभिक पोषण चेतावनी
        </h1>
        <p className="reason-text">
          गंभीर कुपोषण से कई सप्ताह पहले गिरावट को पहचानकर आंगनवाड़ी कार्यकर्ता को एक स्पष्ट हिंदी कदम देना।
        </p>

        {/* 5-Stage Growing Child Vector Illustration */}
        <svg
          viewBox="0 0 340 130"
          width="100%"
          height="130"
          role="img"
          aria-label="6 माह से 5 वर्ष तक बच्चे के विकास के 5 चरण"
        >
          <line x1="20" y1="104" x2="320" y2="104" stroke="#ebe6dc" strokeWidth="2" />
          {STAGES.map((st, idx) => {
            const cx = 42 + idx * 64;
            const footY = 102;
            const torsoTop = footY - st.h + st.r * 2 + 4;
            const headY = footY - st.h + st.r;
            return (
              <g key={st.label}>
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
                  {st.label}
                </text>
              </g>
            );
          })}
        </svg>
      </article>

      <div className="card stack">
        <h3>सुरक्षित और जिम्मेदार प्रणाली</h3>
        <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
          1. विश्व स्वास्थ्य संगठन (WHO) नियम सुरक्षा आधार हैं — एआई जोखिम को कम नहीं कर सकता।
        </p>
        <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
          2. कोई आधार संख्या या बच्चे की फोटो नहीं ली जाती; पूरा काम ऑफ़लाइन भी सुरक्षित चलता है।
        </p>
        <span className="info-pill" style={{ alignSelf: "flex-start" }}>
          <ShieldCheck size={14} aria-hidden="true" />
          <span>प्रोटोटाइप · नमूना डेटा · चिकित्सकीय निदान नहीं</span>
        </span>
      </div>
    </section>
  );
}
