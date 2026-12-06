import { BookOpen, CalendarCheck, Home, Mic, Users } from "lucide-react";
import { useLang } from "../lib/i18n.js";

export default function BottomNav({ activeTab, onChange, onVoiceClick }) {
  const { t, tr } = useLang();
  return (
    <nav className="bottom-nav" aria-label={tr("मुख्य नेविगेशन", "Main navigation")}>
      <button
        type="button"
        className={`bottom-nav-btn ${activeTab === "QUEUE" ? "active" : ""}`}
        aria-current={activeTab === "QUEUE" ? "page" : undefined}
        onClick={() => onChange("QUEUE")}
      >
        <CalendarCheck size={20} aria-hidden="true" />
        <span>{t("navToday")}</span>
      </button>

      <button
        type="button"
        className={`bottom-nav-btn ${activeTab === "HOME_VISIT" ? "active" : ""}`}
        aria-current={activeTab === "HOME_VISIT" ? "page" : undefined}
        onClick={() => onChange("HOME_VISIT")}
      >
        <Home size={20} aria-hidden="true" />
        <span>{t("navHomeVisit")}</span>
      </button>

      <button
        type="button"
        className="nav-mic-slot"
        onClick={onVoiceClick}
        aria-label={t("navSpeak")}
      >
        <span className="nav-mic-circle">
          <Mic size={22} aria-hidden="true" />
        </span>
        <span>{t("navSpeak")}</span>
      </button>

      <button
        type="button"
        className={`bottom-nav-btn ${activeTab === "CENTRE" ? "active" : ""}`}
        aria-current={activeTab === "CENTRE" ? "page" : undefined}
        onClick={() => onChange("CENTRE")}
      >
        <Users size={20} aria-hidden="true" />
        <span>{t("navCentre")}</span>
      </button>

      <button
        type="button"
        className={`bottom-nav-btn ${activeTab === "ABHYAS" ? "active" : ""}`}
        aria-current={activeTab === "ABHYAS" ? "page" : undefined}
        onClick={() => onChange("ABHYAS")}
      >
        <BookOpen size={20} aria-hidden="true" />
        <span>{t("navAbhyas")}</span>
      </button>
    </nav>
  );
}
