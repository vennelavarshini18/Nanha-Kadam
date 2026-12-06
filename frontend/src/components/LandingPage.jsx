import { useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Lock,
  Mic,
  ShieldCheck,
  TrendingDown,
  WifiOff,
  X,
} from "lucide-react";
import { useLang } from "../lib/i18n.js";
import { FootprintLogo } from "./BrandIllustrations.jsx";

const STANDARDS = [
  "WHO Child Growth Standards",
  "MoWCD CMAM Protocol 2023",
  "MoHFW NRC Guidelines",
  "NFHS-5 Uttar Pradesh",
  "Mission Poshan 2.0",
  "UIP Immunization Schedule",
  "Bhashini Ready",
];

const PORTAL_POLICIES = {
  privacy: {
    titleHi: "गोपनीयता नीति",
    titleEn: "Privacy Policy",
    bodyHi: "ऐप में कोई आधार नंबर, सरकारी पहचान पत्र या बच्चों की तस्वीर संग्रहीत नहीं की जाती।",
    bodyEn: "No Aadhaar numbers, government IDs, or child photographs are stored in the app.",
  },
  terms: {
    titleHi: "उपयोग की शर्तें",
    titleEn: "Terms of Use",
    bodyHi: "यह पोर्टल पोषण निगरानी एवं परामर्श सहायता हेतु है; अंतिम निर्णय PHC/NRC दिशानिर्देशों के अनुरूप होते हैं।",
    bodyEn: "Supports nutrition monitoring and counselling; clinical decisions follow PHC/NRC protocols.",
  },
  accessibility: {
    titleHi: "सुगम्यता विवरण",
    titleEn: "Accessibility Statement",
    bodyHi: "उच्च-कंट्रास्ट हिंदी इंटरफ़ेस, बड़े बटन और आवाज़-सक्षम प्रविष्टि के साथ निर्मित।",
    bodyEn: "Built with high-contrast Hindi UI, large touch targets, and voice-assisted entry.",
  },
  help: {
    titleHi: "सहायता एवं संपर्क",
    titleEn: "Help & Support",
    bodyHi: "पोषण हेल्पलाइन: 14408 • महिला एवं बाल विकास विभाग (ICDS / मिशन पोषण 2.0)।",
    bodyEn: "Poshan Helpline: 14408 • Dept. of Women & Child Development (ICDS / Poshan 2.0).",
  },
};

export default function LandingPage({
  loading,
  onLaunchAww,
  onLaunchSupervisor,
  onOpenCredentialLogin,
}) {
  const { lang, toggleLang, tr } = useLang();
  const [activePolicy, setActivePolicy] = useState(null);

  return (
    <div id="top" className="nk-landing">
      {/* Header */}
      <header className="nk-land-nav">
        <div className="nk-container nk-land-nav-inner">
          <div className="nk-land-brand">
            <FootprintLogo size={34} color="#223030" />
            <div>
              <strong className="nk-land-title">
                {tr("नन्हा कदम", "Nanha Kadam")}
              </strong>
              <span className="nk-land-sub">
                {tr("मिशन पोषण 2.0 · ICDS", "Mission Poshan 2.0 · ICDS")}
              </span>
            </div>
          </div>

          <div className="nk-land-nav-actions">
            <button
              type="button"
              className="status-pill-btn"
              onClick={toggleLang}
              aria-label={tr("Switch to English", "हिन्दी में बदलें")}
            >
              <span>{lang === "hi" ? "EN" : "हिन्दी"}</span>
            </button>

            <button
              type="button"
              className="nk-land-login-btn"
              onClick={onOpenCredentialLogin}
              disabled={loading}
            >
              {tr("PIN लॉगिन", "PIN Login")}
            </button>
          </div>
        </div>
      </header>

      {/* Diagonal Split Hero */}
      <section className="nk-hero" aria-labelledby="nk-hero-heading">
        <div className="nk-hero-photo" aria-hidden="true">
          <img src="/hero-children.jpg" alt="" />
        </div>

        <div className="nk-hero-diagonal">
          <div className="nk-hero-content">
            <h1 id="nk-hero-heading" className="nk-hero-h1">
              {tr("समय पर पहचान, स्वस्थ बचपन", "Catch Malnutrition Weeks Early")}
              <span className="nk-hero-en">
                {tr("Catch Malnutrition Weeks Early", "From Scattered Data to Timely Care")}
              </span>
            </h1>
            <p className="nk-hero-copy">
              {tr(
                "ऑफ़लाइन · हिंदी आवाज़ · प्रति बच्चा एक कदम",
                "Offline · Hindi Voice · One Action per Child",
              )}
            </p>

            <div className="nk-hero-ctas">
              <button
                type="button"
                className="nk-cta-primary"
                onClick={onLaunchAww}
                disabled={loading}
              >
                <span>{tr("आंगनवाड़ी ऐप (AWW)", "AWW App Demo")}</span>
                <ArrowRight size={18} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="nk-cta-secondary"
                onClick={onLaunchSupervisor}
                disabled={loading}
              >
                <span>{tr("सुपरवाइज़र", "Supervisor")}</span>
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              className="nk-hero-cred-link"
              onClick={onOpenCredentialLogin}
              disabled={loading}
            >
              {tr("PIN से लॉगिन करें →", "Sign in with PIN →")}
            </button>
          </div>
        </div>
      </section>

      {/* Dark / White Strip Under Hero */}
      <section className="nk-strip" aria-label="NFHS-5 Baseline">
        <div className="nk-strip-dark">
          <div className="nk-strip-inner">
            <span className="nk-strip-eyebrow">NFHS-5 UP</span>
            <h2 className="nk-strip-stat">17.3% Wasting · 32.1% Underweight</h2>
            <p className="nk-strip-desc">
              {tr("सीमा पार होने के बाद चेतावनी देर से मिलती है।", "Static WHO alerts fire too late.")}
            </p>
          </div>
        </div>

        <div className="nk-strip-white">
          <div className="nk-aarav-card">
            <div className="nk-aarav-head">
              <span className="nk-aarav-badge">
                <TrendingDown size={14} aria-hidden="true" />
                {tr("प्रारंभिक संकेत", "Early Warning")}
              </span>
              <span className="nk-aarav-tag">{tr("आरव · 14 माह", "Aarav · 14m")}</span>
            </div>
            <strong className="nk-aarav-title">
              {tr("WHZ -1.6 → वजन ठहराव समय पर पकड़ा गया", "WHZ -1.6 → Weight Flatline caught early")}
            </strong>
          </div>
        </div>
      </section>

      {/* 3 Tinted Workflow Cards */}
      <section id="workflows" className="nk-cards-section" aria-label={tr("कार्यप्रणाली", "Workflows")}>
        <div className="nk-container">
          <div className="nk-cards-grid">
            <article className="nk-tint-card nk-tint-teal">
              <span className="nk-card-tier">0–3 {tr("वर्ष", "YEARS")}</span>
              <h3>{tr("गृह भेंट मोड", "Home Visit Mode")}</h3>
              <p>{tr("हिंदी आवाज़ प्रविष्टि और वजन ठहराव चेतावनी", "Hindi voice entry & growth flatline alerts")}</p>
              <button type="button" className="nk-card-btn" onClick={onLaunchAww} disabled={loading}>
                {tr("खोलें", "Open")}
              </button>
            </article>

            <article className="nk-tint-card nk-tint-amber">
              <span className="nk-card-tier">3–6 {tr("वर्ष", "YEARS")}</span>
              <h3>{tr("केंद्र उपस्थिति", "Centre Roll-Call")}</h3>
              <p>{tr("30-सेकंड उपस्थिति और पोषण ट्रैकिंग", "30-second roll-call & meal tracking")}</p>
              <button type="button" className="nk-card-btn" onClick={onLaunchAww} disabled={loading}>
                {tr("खोलें", "Open")}
              </button>
            </article>

            <article className="nk-tint-card nk-tint-terracotta">
              <span className="nk-card-tier">{tr("सेक्टर · NRC", "SECTOR · NRC")}</span>
              <h3>{tr("सुपरवाइज़र डैशबोर्ड", "Supervisor View")}</h3>
              <p>{tr("वार्ड समीक्षा, THR और 1-टैप रेफरल पर्ची", "Ward overview, THR & 1-tap referral slip")}</p>
              <button
                type="button"
                className="nk-card-btn"
                onClick={onLaunchSupervisor}
                disabled={loading}
              >
                {tr("खोलें", "Open")}
              </button>
            </article>
          </div>
        </div>
      </section>

      {/* Bottom 4 Proof Points */}
      <section id="proof" className="nk-proof-section" aria-labelledby="nk-proof-heading">
        <div className="nk-container">
          <div className="nk-proof-header">
            <h2 id="nk-proof-heading">
              {tr("सरल, सुरक्षित और ऑफ़लाइन", "Simple, Safe & Offline-First")}
            </h2>
          </div>

          <div className="nk-proof-grid">
            <div className="nk-proof-item">
              <div className="nk-proof-icon nk-icon-teal">
                <WifiOff size={22} aria-hidden="true" />
              </div>
              <h3>{tr("100% ऑफ़लाइन", "100% Offline")}</h3>
              <p>{tr("बिना इंटरनेट बेसिक फोन पर चलता है", "Works with zero signal")}</p>
            </div>

            <div className="nk-proof-item">
              <div className="nk-proof-icon nk-icon-amber">
                <Mic size={22} aria-hidden="true" />
              </div>
              <h3>{tr("हिंदी आवाज़", "Hindi Voice")}</h3>
              <p>{tr("बोलकर माप दर्ज करें, एक-टैप पुष्टि", "Speak weights, 1-tap confirm")}</p>
            </div>

            <div className="nk-proof-item">
              <div className="nk-proof-icon nk-icon-terracotta">
                <ShieldCheck size={22} aria-hidden="true" />
              </div>
              <h3>{tr("WHO मानक सुरक्षा", "WHO Safety Floor")}</h3>
              <p>{tr("मानक नियम जोखिम तय करते हैं", "Clinical rules own risk")}</p>
            </div>

            <div className="nk-proof-item">
              <div className="nk-proof-icon nk-icon-slate">
                <Lock size={22} aria-hidden="true" />
              </div>
              <h3>{tr("पूर्ण गोपनीयता", "Privacy-First")}</h3>
              <p>{tr("कोई सरकारी ID या फोटो नहीं", "Zero IDs or child photos")}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Fixed Background Parallax CTA Banner */}
      <section
        className="relative w-full min-h-[300px] flex items-center justify-center bg-cover bg-right-top md:bg-fixed"
        style={{ backgroundImage: "url('/images/anganwadi-parallax.jpg')" }}
        aria-label={tr("डेमो प्रारंभ करें", "Launch Demo")}
      >
        <div className="w-full min-h-[300px] flex items-center justify-center bg-[#223030]/75 py-10 px-6 text-center text-[#EFEFE9]">
          <div className="max-w-2xl mx-auto">
            <h2 className="text-2xl md:text-4xl font-bold text-[#EFEFE9] mb-5">
              {tr("हर बच्चे की सेहत पर समय रहते नज़र", "Timely Care for Every Child")}
            </h2>
            <button
              type="button"
              onClick={onLaunchAww}
              disabled={loading}
              className="bg-[#EFEFE9] text-[#223030] font-bold px-6 py-3 rounded-lg shadow-md hover:bg-[#E8D9CD] transition cursor-pointer inline-flex items-center gap-2"
            >
              <span>{tr("डेमो शुरू करें →", "Start Demo →")}</span>
            </button>
          </div>
        </div>
      </section>

      {/* Infinite Horizontal Marquee Strip */}
      <section id="standards" className="bg-[#EFEFE9] py-8 border-t border-b border-[#DED5C8]" aria-label={tr("राष्ट्रीय स्वास्थ्य मानक", "Official Standards")}>
        <div className="nk-container mb-4">
          <p className="text-xs font-bold tracking-wider uppercase text-[#4E5B56]">
            {tr("— राष्ट्रीय एवं अंतर्राष्ट्रीय स्वास्थ्य मानक", "— Grounded In Official Standards")}
          </p>
        </div>

        <div className="overflow-hidden w-full group">
          <div className="nk-marquee-track flex w-max gap-4 group-hover:[animation-play-state:paused]">
            {[...STANDARDS, ...STANDARDS].map((label, idx) => (
              <span
                key={`${label}-${idx}`}
                className="inline-flex items-center gap-2 whitespace-nowrap bg-white border border-[#DED5C8] text-[#223030] px-5 py-2 rounded-full text-sm font-semibold shadow-xs"
              >
                <CheckCircle2 size={15} className="text-[#586354] shrink-0" aria-hidden="true" />
                {label}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* COZY Deep Forest Slate Footer */}
      <footer className="bg-[#223030] text-[#EFEFE9]">
        <div className="max-w-7xl mx-auto px-6 py-10">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <FootprintLogo size={30} color="#BBA58F" />
                <span className="text-lg font-bold text-[#EFEFE9]">
                  {tr("नन्हा कदम • Nanha Kadam", "Nanha Kadam • नन्हा कदम")}
                </span>
              </div>
              <p className="text-xs text-[#E8D9CD]">
                {tr("ICDS · मिशन पोषण 2.0 पहल", "ICDS · Mission Poshan 2.0")}
              </p>
            </div>

            <div>
              <h3 className="text-sm font-bold text-[#EFEFE9] mb-2">
                {tr("त्वरित लिंक", "Quick Links")}
              </h3>
              <ul className="space-y-1.5 list-none p-0 m-0">
                <li>
                  <a href="#top" className="text-[#E8D9CD] hover:text-white text-sm no-underline inline-block min-h-0">
                    {tr("मुख्य पृष्ठ", "Home")}
                  </a>
                </li>
                <li>
                  <a href="#workflows" className="text-[#E8D9CD] hover:text-white text-sm no-underline inline-block min-h-0">
                    {tr("कार्यप्रणाली", "Workflows")}
                  </a>
                </li>
                <li>
                  <a href="#proof" className="text-[#E8D9CD] hover:text-white text-sm no-underline inline-block min-h-0">
                    {tr("ऑफ़लाइन एवं सुरक्षा", "Offline & Safety")}
                  </a>
                </li>
                <li>
                  <a href="#standards" className="text-[#E8D9CD] hover:text-white text-sm no-underline inline-block min-h-0">
                    {tr("स्वास्थ्य मानक", "Standards")}
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-sm font-bold text-[#EFEFE9] mb-2">
                {tr("नीतियाँ एवं सहायता", "Policies & Help")}
              </h3>
              <ul className="space-y-1.5 list-none p-0 m-0">
                <li>
                  <button
                    type="button"
                    onClick={() => setActivePolicy("privacy")}
                    className="bg-transparent border-0 p-0 text-[#E8D9CD] hover:text-white text-sm font-normal text-left min-h-0 cursor-pointer"
                  >
                    {tr("गोपनीयता नीति", "Privacy Policy")}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => setActivePolicy("terms")}
                    className="bg-transparent border-0 p-0 text-[#E8D9CD] hover:text-white text-sm font-normal text-left min-h-0 cursor-pointer"
                  >
                    {tr("उपयोग की शर्तें", "Terms of Use")}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => setActivePolicy("accessibility")}
                    className="bg-transparent border-0 p-0 text-[#E8D9CD] hover:text-white text-sm font-normal text-left min-h-0 cursor-pointer"
                  >
                    {tr("सुगम्यता विवरण", "Accessibility")}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => setActivePolicy("help")}
                    className="bg-transparent border-0 p-0 text-[#E8D9CD] hover:text-white text-sm font-normal text-left min-h-0 cursor-pointer"
                  >
                    {tr("पोषण हेल्पलाइन: 14408", "Poshan Helpline: 14408")}
                  </button>
                </li>
              </ul>

              <button
                type="button"
                onClick={onOpenCredentialLogin}
                disabled={loading}
                className="bg-[#BBA58F] hover:bg-[#A68E76] text-[#223030] font-bold px-5 py-2 rounded-lg min-h-[40px] mt-3 cursor-pointer text-sm"
              >
                {tr("PIN लॉगिन", "PIN Login")}
              </button>
            </div>
          </div>
        </div>

        <div className="border-t border-[#364747] bg-[#182222]">
          <div className="max-w-7xl mx-auto px-6 py-3 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#E8D9CD] text-center sm:text-left">
            <span>{tr("© 2026 नन्हा कदम • उत्तर प्रदेश", "© 2026 Nanha Kadam • Uttar Pradesh")}</span>
            <span>{tr("WHO, MoWCD CMAM 2023 एवं MoHFW मानकों पर आधारित", "WHO, MoWCD CMAM 2023 & MoHFW Standards")}</span>
          </div>
        </div>
      </footer>

      {/* Policy Modal */}
      {activePolicy && PORTAL_POLICIES[activePolicy] && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="policy-modal-title"
        >
          <div className="bg-[#EFEFE9] text-[#223030] rounded-xl max-w-md w-full p-6 shadow-xl border border-[#DED5C8]">
            <div className="flex items-start justify-between gap-4 mb-3">
              <h3 id="policy-modal-title" className="text-base font-bold text-[#223030] m-0">
                {tr(PORTAL_POLICIES[activePolicy].titleHi, PORTAL_POLICIES[activePolicy].titleEn)}
              </h3>
              <button
                type="button"
                onClick={() => setActivePolicy(null)}
                aria-label={tr("बंद करें", "Close")}
                className="bg-[#E8D9CD] text-[#223030] rounded-lg p-1.5 min-h-0"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <p className="text-sm leading-relaxed text-[#4E5B56] m-0">
              {tr(PORTAL_POLICIES[activePolicy].bodyHi, PORTAL_POLICIES[activePolicy].bodyEn)}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
