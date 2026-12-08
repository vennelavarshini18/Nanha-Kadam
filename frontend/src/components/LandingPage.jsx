import { useEffect, useRef, useState } from "react";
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

export default function LandingPage({ loading, onOpenCredentialLogin }) {
  const { lang, toggleLang, tr } = useLang();
  const [activePolicy, setActivePolicy] = useState(null);
  const [meadowVisible, setMeadowVisible] = useState(false);
  const meadowRef = useRef(null);
  const heroVideoRef = useRef(null);

  useEffect(() => {
    const el = meadowRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setMeadowVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setMeadowVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.12 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleVideoLoaded = (e) => {
    e.currentTarget.playbackRate = 0.55;
  };

  const handleVideoTimeUpdate = (e) => {
    const vid = e.currentTarget;
    if (vid.duration > 5.2 && vid.currentTime >= 5.0) {
      vid.currentTime = 0;
    }
  };

  return (
    <div id="top" className="min-h-screen w-full overflow-x-hidden bg-[#FDF8F3] text-[#2B2129]">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E8DDD5] bg-[#FDF8F3]/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <FootprintLogo size={36} />
            <div className="min-w-0">
              <strong className="block text-base sm:text-lg font-extrabold tracking-tight text-[#5E3A73] truncate">
                {tr("नन्हा कदम", "Nanha Kadam")}
              </strong>
              <span className="block text-[11px] sm:text-xs font-medium text-[#6E626A] truncate">
                {tr("मिशन पोषण 2.0 • ICDS", "Mission Poshan 2.0 • ICDS")}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              className="px-3.5 py-2 rounded-full border border-[#E8DDD5] bg-white hover:bg-[#F3E8FA] text-[#5E3A73] text-xs font-bold transition cursor-pointer"
              onClick={toggleLang}
              aria-label={tr("Switch to English", "हिन्दी में बदलें")}
            >
              {lang === "hi" ? "EN" : "हिन्दी"}
            </button>

            <button
              type="button"
              className="px-5 py-2 rounded-full bg-[#5E3A73] hover:bg-[#4A2C5C] text-white text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
              onClick={onOpenCredentialLogin}
              disabled={loading}
            >
              {tr("लॉगिन", "Login")}
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section — Seamless Corner-Merged Looping Video */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-6" aria-labelledby="nk-hero-heading">
        <div
          className="rounded-3xl overflow-hidden shadow-xl grid grid-cols-1 lg:grid-cols-12"
          style={{ background: "linear-gradient(135deg, #5E3A73 0%, #7C5295 100%)" }}
        >
          {/* Left Copy Column */}
          <div className="lg:col-span-6 p-7 sm:p-10 lg:p-12 flex flex-col justify-center gap-5 text-white relative z-10">
            <span className="inline-flex items-center gap-2 self-start px-3.5 py-1.5 rounded-full bg-white/15 border border-white/25 text-xs font-bold tracking-wide text-[#F3E8FA]">
              <span className="w-2 h-2 rounded-full bg-[#D98A7C]" aria-hidden="true" />
              {tr("मिशन पोषण 2.0 • ICDS साथी", "Mission Poshan 2.0 • ICDS Companion")}
            </span>

            <h1 id="nk-hero-heading" className="text-3xl sm:text-4xl lg:text-[42px] font-extrabold leading-[1.14] tracking-tight m-0 text-white">
              {tr("समय पर पहचान, स्वस्थ बचपन", "Catch Malnutrition Weeks Early")}
              <span className="block mt-2 text-lg sm:text-xl font-semibold text-[#F3E8FA]">
                {tr("बिखरे आंकड़ों से समय पर देखभाल तक", "From Scattered Data to Timely Care")}
              </span>
            </h1>

            <p className="text-sm sm:text-base text-white/90 font-medium m-0 leading-relaxed">
              {tr(
                "ऑफ़लाइन · हिंदी आवाज़ · प्रति बच्चा एक कदम",
                "Offline · Hindi Voice · One Action per Child",
              )}
            </p>

            <div className="pt-1 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full bg-white hover:bg-[#F3E8FA] text-[#5E3A73] font-extrabold text-sm sm:text-base shadow-md transition cursor-pointer"
                onClick={onOpenCredentialLogin}
                disabled={loading}
              >
                <span>{tr("लॉगिन करें", "Login")}</span>
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Right Video Stage */}
          <div className="lg:col-span-6 relative overflow-hidden min-h-[340px] lg:min-h-[420px] lg:rounded-tl-[44px]">
            <video
              ref={heroVideoRef}
              src="/videos/hero-meal.mp4"
              poster="/illustrations/aww-login.png"
              autoPlay
              loop
              muted
              playsInline
              preload="metadata"
              onLoadedMetadata={handleVideoLoaded}
              onTimeUpdate={handleVideoTimeUpdate}
              className="absolute inset-0 w-full h-full object-cover object-center"
              aria-label={tr("आंगनवाड़ी पोषण भोजन एनीमेशन", "Anganwadi nutrition meal animation")}
            />
            {/* Multi-stop feathering into the Berry Plum hero */}
            <div
              className="hidden lg:block absolute inset-0 pointer-events-none"
              style={{
                background:
                  "linear-gradient(to right, #5E3A73 0%, rgba(94,58,115,0.65) 16%, rgba(124,82,149,0.22) 30%, transparent 46%)",
              }}
              aria-hidden="true"
            />
            <div
              className="lg:hidden absolute inset-0 pointer-events-none"
              style={{
                background:
                  "linear-gradient(to bottom, #6D4786 0%, rgba(109,71,134,0.48) 18%, transparent 42%)",
              }}
              aria-hidden="true"
            />
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background:
                  "linear-gradient(to top, rgba(94,58,115,0.52) 0%, rgba(253,248,243,0.12) 14%, transparent 32%)",
              }}
              aria-hidden="true"
            />
          </div>
        </div>
      </section>

      {/* NFHS-5 & Early-Warning Proof Strip */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 mt-6" aria-label="NFHS-5 Baseline">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
          <div className="md:col-span-7 rounded-3xl bg-[#F5ECE4] border border-[#E8DDD5] p-6 sm:p-7 flex flex-col justify-center">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#5E3A73]">
              NFHS-5 UP
            </span>
            <h2 className="mt-1.5 text-xl sm:text-2xl font-extrabold text-[#2B2129] m-0">
              17.3% Wasting · 32.1% Underweight
            </h2>
            <p className="mt-1.5 text-sm text-[#6E626A] m-0">
              {tr("सीमा पार होने के बाद चेतावनी देर से मिलती है।", "Static WHO alerts fire too late.")}
            </p>
          </div>

          <div className="md:col-span-5 rounded-3xl bg-white border border-[#E8DDD5] p-6 sm:p-7 shadow-xs flex flex-col justify-center">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#D98A7C]/15 text-[#9B4D41] text-xs font-bold">
                <span className="w-2 h-2 rounded-full bg-[#D98A7C] animate-pulse" aria-hidden="true" />
                <TrendingDown size={14} aria-hidden="true" />
                {tr("प्रारंभिक संकेत", "Early Warning")}
              </span>
              <span className="px-3 py-1 rounded-full bg-[#F3E8FA] text-[#5E3A73] text-xs font-bold">
                {tr("आरव · 14 माह", "Aarav · 14m")}
              </span>
            </div>
            <strong className="mt-3 text-base sm:text-lg font-extrabold text-[#2B2129] block">
              {tr("WHZ -1.6 → वजन ठहराव समय पर पकड़ा गया", "WHZ -1.6 → Weight Flatline caught early")}
            </strong>
          </div>
        </div>
      </section>

      {/* 3 Role & Mode Bento Cards */}
      <section id="workflows" className="max-w-6xl mx-auto px-4 sm:px-6 mt-10" aria-label={tr("कार्यप्रणाली", "Workflows")}>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Card 1: Home Visit Mode */}
          <article className="rounded-3xl bg-white border border-[#E8DDD5] p-6 min-h-[255px] md:min-h-[275px] relative overflow-hidden flex flex-col justify-between shadow-xs hover:border-[#7C5295] hover:-translate-y-1 transition-all duration-300">
            <div className="relative z-10 max-w-[66%]">
              <span className="inline-block px-3 py-1 rounded-full bg-[#F3E8FA] text-[#5E3A73] text-[11px] font-extrabold tracking-wider uppercase">
                0–3 {tr("वर्ष", "YEARS")}
              </span>
              <h3 className="mt-3 text-xl font-extrabold text-[#2B2129] m-0">
                {tr("गृह भेंट मोड", "Home Visit Mode")}
              </h3>
              <p className="mt-2 text-sm text-[#6E626A] leading-relaxed m-0">
                {tr("हिंदी आवाज़ प्रविष्टि और वजन ठहराव चेतावनी", "Hindi voice entry & growth flatline alerts")}
              </p>
            </div>
            <span
              className="absolute bottom-0 right-0 w-44 h-44 rounded-tl-[96px] bg-gradient-to-tl from-[#F3E8FA]/90 via-[#FDF8F3]/60 to-transparent pointer-events-none"
              aria-hidden="true"
            />
            <div
              className="absolute bottom-0 right-0 w-44 h-36 md:w-48 md:h-40 rounded-tl-[72px] overflow-hidden pointer-events-none z-[1]"
              style={{
                maskImage: "radial-gradient(ellipse 85% 85% at 62% 58%, #000 58%, transparent 100%)",
                WebkitMaskImage: "radial-gradient(ellipse 85% 85% at 62% 58%, #000 58%, transparent 100%)",
              }}
            >
              <img
                src="/illustrations/home-visit.png"
                alt=""
                className="w-full h-full object-cover object-center"
              />
            </div>
          </article>

          {/* Card 2: Centre Roll-Call */}
          <article className="rounded-3xl bg-white border border-[#E8DDD5] p-6 min-h-[255px] md:min-h-[275px] relative overflow-hidden flex flex-col justify-between shadow-xs hover:border-[#7C5295] hover:-translate-y-1 transition-all duration-300">
            <div className="relative z-10 max-w-[66%]">
              <span className="inline-block px-3 py-1 rounded-full bg-[#D98A7C]/15 text-[#9B4D41] text-[11px] font-extrabold tracking-wider uppercase">
                3–6 {tr("वर्ष", "YEARS")}
              </span>
              <h3 className="mt-3 text-xl font-extrabold text-[#2B2129] m-0">
                {tr("केंद्र उपस्थिति", "Centre Roll-Call")}
              </h3>
              <p className="mt-2 text-sm text-[#6E626A] leading-relaxed m-0">
                {tr("30-सेकंड उपस्थिति और पोषण ट्रैकिंग", "30-second roll-call & meal tracking")}
              </p>
            </div>
            <span
              className="absolute bottom-0 right-0 w-44 h-44 rounded-tl-[96px] bg-gradient-to-tl from-[#F3E8FA]/90 via-[#FDF8F3]/60 to-transparent pointer-events-none"
              aria-hidden="true"
            />
            <div
              className="absolute bottom-0 right-0 w-44 h-36 md:w-48 md:h-40 rounded-tl-[72px] overflow-hidden pointer-events-none z-[1]"
              style={{
                maskImage: "radial-gradient(ellipse 85% 85% at 62% 58%, #000 58%, transparent 100%)",
                WebkitMaskImage: "radial-gradient(ellipse 85% 85% at 62% 58%, #000 58%, transparent 100%)",
              }}
            >
              <img
                src="/illustrations/book-tent-kids.png"
                alt=""
                className="w-full h-full object-cover object-center"
              />
            </div>
          </article>

          {/* Card 3: Supervisor View */}
          <article className="rounded-3xl bg-white border border-[#E8DDD5] p-6 min-h-[255px] md:min-h-[275px] relative overflow-hidden flex flex-col justify-between shadow-xs hover:border-[#7C5295] hover:-translate-y-1 transition-all duration-300">
            <div className="relative z-10 max-w-[64%]">
              <span className="inline-block px-3 py-1 rounded-full bg-[#F3E8FA] text-[#5E3A73] text-[11px] font-extrabold tracking-wider uppercase">
                {tr("सेक्टर • NRC", "SECTOR • NRC")}
              </span>
              <h3 className="mt-3 text-xl font-extrabold text-[#2B2129] m-0">
                {tr("सुपरवाइज़र डैशबोर्ड", "Supervisor View")}
              </h3>
              <p className="mt-2 text-sm text-[#6E626A] leading-relaxed m-0">
                {tr("वार्ड समीक्षा, THR और 1-टैप रेफरल पर्ची", "Ward overview, THR & 1-tap referral slip")}
              </p>
            </div>
            <span
              className="absolute bottom-0 right-0 w-44 h-44 rounded-tl-[96px] bg-gradient-to-tl from-[#F3E8FA]/90 via-[#FDF8F3]/60 to-transparent pointer-events-none"
              aria-hidden="true"
            />
            <img
              src="/illustrations/mukhya-sevika-login.png"
              alt=""
              className="absolute bottom-0 right-2 h-40 md:h-44 w-auto max-w-[46%] object-contain object-bottom pointer-events-none z-[1]"
            />
          </article>
        </div>
      </section>

      {/* Simple, Safe & Offline-First 4-Card Grid */}
      <section id="proof" className="max-w-6xl mx-auto px-4 sm:px-6 mt-14" aria-labelledby="nk-proof-heading">
        <div className="mb-6">
          <h2 id="nk-proof-heading" className="text-2xl sm:text-3xl font-extrabold text-[#2B2129] m-0">
            {tr("सरल, सुरक्षित और ऑफ़लाइन", "Simple, Safe & Offline-First")}
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {[
            {
              icon: WifiOff,
              title: tr("100% ऑफ़लाइन", "100% Offline"),
              desc: tr("बिना इंटरनेट बेसिक फोन पर चलता है", "Works with zero signal"),
              bg: "bg-white",
            },
            {
              icon: Mic,
              title: tr("हिंदी आवाज़", "Hindi Voice"),
              desc: tr("बोलकर माप दर्ज करें, एक-टैप पुष्टि", "Speak weights, 1-tap confirm"),
              bg: "bg-[#F5ECE4]/70",
            },
            {
              icon: ShieldCheck,
              title: tr("WHO मानक सुरक्षा", "WHO Safety Floor"),
              desc: tr("मानक नियम जोखिम तय करते हैं", "Clinical rules own risk"),
              bg: "bg-white",
            },
            {
              icon: Lock,
              title: tr("पूर्ण गोपनीयता", "Privacy-First"),
              desc: tr("कोई सरकारी ID या फोटो नहीं", "Zero IDs or child photos"),
              bg: "bg-[#F5ECE4]/70",
            },
          ].map(({ icon: Icon, title, desc, bg }) => (
            <div
              key={title}
              className={`${bg} rounded-[20px] border border-[#E8DDD5] p-6 shadow-xs hover:-translate-y-1 transition-all duration-300`}
            >
              <span className="w-11 h-11 rounded-2xl bg-[#F3E8FA] text-[#5E3A73] inline-flex items-center justify-center">
                <Icon size={21} aria-hidden="true" />
              </span>
              <h3 className="mt-4 text-lg font-extrabold text-[#2B2129] m-0">{title}</h3>
              <p className="mt-1.5 text-sm text-[#6E626A] m-0 leading-relaxed">{desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Grounded Official Standards Marquee */}
      <section id="standards" className="mt-14 bg-[#F5ECE4] py-7 border-y border-[#E8DDD5]" aria-label={tr("राष्ट्रीय स्वास्थ्य मानक", "Official Standards")}>
        <div className="max-w-6xl mx-auto px-4 sm:px-6 mb-4">
          <p className="text-xs font-extrabold tracking-wider uppercase text-[#5E3A73] m-0">
            {tr("— राष्ट्रीय एवं अंतर्राष्ट्रीय स्वास्थ्य मानक", "— Grounded In Official Standards")}
          </p>
        </div>

        <div className="overflow-hidden w-full group">
          <div className="nk-marquee-track flex w-max gap-4 group-hover:[animation-play-state:paused]">
            {[...STANDARDS, ...STANDARDS].map((label, idx) => (
              <span
                key={`${label}-${idx}`}
                className="inline-flex items-center gap-2 whitespace-nowrap bg-white border border-[#E8DDD5] text-[#2B2129] px-5 py-2 rounded-full text-sm font-semibold shadow-xs"
              >
                <CheckCircle2 size={15} className="text-[#5E3A73] shrink-0" aria-hidden="true" />
                {label}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Animated Children Meadow Footer */}
      <section ref={meadowRef} className="relative w-full overflow-hidden pt-4 bg-[#FDF8F3]" aria-label={tr("स्वस्थ बचपन", "Healthy Childhood")}>
        <div
          className="relative w-full transition-all duration-700 ease-out"
          style={{
            opacity: meadowVisible ? 1 : 0,
            transform: meadowVisible ? "translateY(0)" : "translateY(24px)",
          }}
        >
          <div className="relative w-full overflow-hidden">
            <img
              src="/illustrations/footer-children-play.png"
              alt={tr("खेलते हुए स्वस्थ बच्चे", "Happy healthy children playing in the meadow")}
              className="w-full h-[210px] sm:h-[270px] md:h-[330px] object-cover object-[center_35%] block nk-footer-breeze"
            />
            <div
              className="absolute inset-x-0 top-0 h-10 pointer-events-none"
              style={{
                background: "linear-gradient(to bottom, #FDF8F3 0%, transparent 100%)",
              }}
              aria-hidden="true"
            />
          </div>
        </div>
      </section>

      {/* Compact Grounded Footer Strip */}
      <footer className="bg-[#5E3A73] text-white mt-0">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 flex flex-col md:flex-row items-center justify-between gap-4 text-xs sm:text-sm">
          <div className="flex items-center gap-2.5">
            <FootprintLogo size={32} />
            <span className="font-bold">
              {tr("नन्हा कदम • मिशन पोषण 2.0 • ICDS", "Nanha Kadam • Mission Poshan 2.0 • ICDS")}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-4 text-[#F3E8FA]">
            <button
              type="button"
              onClick={() => setActivePolicy("privacy")}
              className="bg-transparent border-0 p-0 text-xs text-[#F3E8FA] hover:text-white cursor-pointer min-h-0"
            >
              {tr("गोपनीयता", "Privacy")}
            </button>
            <button
              type="button"
              onClick={() => setActivePolicy("terms")}
              className="bg-transparent border-0 p-0 text-xs text-[#F3E8FA] hover:text-white cursor-pointer min-h-0"
            >
              {tr("शर्तें", "Terms")}
            </button>
            <button
              type="button"
              onClick={() => setActivePolicy("help")}
              className="bg-transparent border-0 p-0 text-xs text-[#F3E8FA] hover:text-white cursor-pointer min-h-0"
            >
              {tr("हेल्पलाइन: 14408", "Helpline: 14408")}
            </button>
            <button
              type="button"
              onClick={toggleLang}
              className="px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-bold cursor-pointer min-h-0"
            >
              {lang === "hi" ? "English" : "हिन्दी"}
            </button>
            <button
              type="button"
              onClick={onOpenCredentialLogin}
              disabled={loading}
              className="px-4 py-1.5 rounded-full bg-white hover:bg-[#F3E8FA] text-[#5E3A73] text-xs font-extrabold cursor-pointer min-h-0"
            >
              {tr("लॉगिन", "Login")}
            </button>
          </div>
        </div>
      </footer>

      {activePolicy && PORTAL_POLICIES[activePolicy] && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="policy-modal-title"
          onClick={() => setActivePolicy(null)}
        >
          <div className="modal-card stack" onClick={(e) => e.stopPropagation()}>
            <div className="row-between">
              <h2 id="policy-modal-title" style={{ margin: 0, fontSize: "18px" }}>
                {lang === "en" ? PORTAL_POLICIES[activePolicy].titleEn : PORTAL_POLICIES[activePolicy].titleHi}
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setActivePolicy(null)}
                aria-label={tr("बंद करें", "Close")}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            <p className="reason-text">
              {lang === "en" ? PORTAL_POLICIES[activePolicy].bodyEn : PORTAL_POLICIES[activePolicy].bodyHi}
            </p>
            <button
              type="button"
              className="primary-btn"
              onClick={() => setActivePolicy(null)}
            >
              {tr("ठीक है", "Close")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
