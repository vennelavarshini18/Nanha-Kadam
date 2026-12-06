import { useState } from "react";
import { ClipboardCheck, HeartHandshake, Mic } from "lucide-react";
import { useLang } from "../lib/i18n.js";

const CARD_ICONS = [HeartHandshake, Mic, ClipboardCheck];

export default function FirstRunIntro({ onDone }) {
  const { t } = useLang();
  const [step, setStep] = useState(0);
  const cards = t("introCards");
  const current = cards[step];
  const Icon = CARD_ICONS[step] || HeartHandshake;
  const isLast = step === cards.length - 1;

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="intro-title">
      <div className="sheet-panel stack" style={{ textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" className="secondary-btn" onClick={onDone}>
            {t("skip")}
          </button>
        </div>

        <div style={{ display: "flex", justifyContent: "center", color: "var(--brand-primary)" }}>
          <Icon size={48} aria-hidden="true" />
        </div>

        <h2 id="intro-title">{current.title}</h2>
        <p className="muted" style={{ fontSize: "1rem" }}>
          {current.body}
        </p>

        <div className="intro-dots" aria-hidden="true">
          {cards.map((_, idx) => (
            <span key={idx} className={`intro-dot ${idx === step ? "active" : ""}`} />
          ))}
        </div>

        <button
          type="button"
          className="primary-btn"
          onClick={() => {
            if (isLast) onDone();
            else setStep((s) => s + 1);
          }}
        >
          {isLast ? t("start") : t("next")}
        </button>
      </div>
    </div>
  );
}
