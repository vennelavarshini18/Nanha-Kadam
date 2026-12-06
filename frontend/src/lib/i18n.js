import { createContext, createElement, useCallback, useContext, useEffect, useState } from "react";

export const UI_STRINGS = {
  hi: {
    offlineBanner: "इंटरनेट नहीं है. आपका काम सुरक्षित है, बाद में सिंक होगा.",
    statusSafe: "सब सुरक्षित",
    statusPending: "सिंक बाकी",
    statusOffline: "ऑफ़लाइन",
    syncPanelTitle: "सिंक स्थिति",
    syncPanelEmpty: "सभी रिकॉर्ड सुरक्षित हैं। कोई बदलाव सिंक के लिए बाकी नहीं है।",
    syncPanelPending: "रिकॉर्ड ऑफ़लाइन सहेजे गए हैं। इंटरनेट मिलने पर अपने-आप सिंक होंगे।",
    settingsTitle: "सेटिंग्स",
    textSizeLabel: "अक्षर का आकार",
    highContrastLabel: "उच्च कंट्रास्ट (साफ दिखे)",
    languageLabel: "भाषा / Language",
    languageHi: "हिन्दी",
    languageEn: "English",
    demoReset: "डेटा रीसेट",
    switchRole: "भूमिका बदलें",
    prototypeNotice: "नन्हा कदम · ICDS पोषण सहायता",
    close: "बंद करें",
    skip: "छोड़ें",
    next: "आगे बढ़ें",
    start: "शुरू करें",
    navToday: "आज",
    navHomeVisit: "गृह भ्रमण",
    navSpeak: "बोलें",
    navCentre: "केंद्र",
    navAbhyas: "अभ्यास",
    abhyasEmpty: "अभ्यास के केस जल्द यहाँ मिलेंगे",
    introCards: [
      {
        title: "आज के ज़रूरी बच्चे",
        body: "हर दिन सबसे पहले ध्यान देने वाले 3 बच्चे ऊपर दिखते हैं।",
      },
      {
        title: "बोलकर या टैप से माप दर्ज करें",
        body: "वजन, लंबाई और MUAC आसानी से दर्ज करें — ऑफ़लाइन भी काम करता है।",
      },
      {
        title: "एक स्पष्ट अगला कदम",
        body: "हर बच्चे के लिए सरल हिंदी में कारण और एक अगला कदम मिलता है।",
      },
    ],
  },
  en: {
    offlineBanner: "You are offline. Your work is saved safely and will sync later.",
    statusSafe: "All synced",
    statusPending: "Pending sync",
    statusOffline: "Offline",
    syncPanelTitle: "Sync Status",
    syncPanelEmpty: "All records are safe. No changes waiting to sync.",
    syncPanelPending: "Records saved offline. They will sync automatically when online.",
    settingsTitle: "Settings",
    textSizeLabel: "Text Size",
    highContrastLabel: "High Contrast",
    languageLabel: "Language / भाषा",
    languageHi: "हिन्दी",
    languageEn: "English",
    demoReset: "Reset Data",
    switchRole: "Switch Role",
    prototypeNotice: "Nanha Kadam · ICDS Nutrition Companion",
    close: "Close",
    skip: "Skip",
    next: "Next",
    start: "Get Started",
    navToday: "Today",
    navHomeVisit: "Home Visits",
    navSpeak: "Speak",
    navCentre: "Centre",
    navAbhyas: "Practice",
    abhyasEmpty: "Practice cases will appear here soon",
    introCards: [
      {
        title: "Today's Priority Children",
        body: "The top 3 children needing attention appear first every day.",
      },
      {
        title: "Record by Voice or Tap",
        body: "Enter weight, length/height, and MUAC easily — works offline too.",
      },
      {
        title: "One Clear Next Action",
        body: "Each child gets a plain-language reason and one clear next step.",
      },
    ],
  },
};

let activeLang = "hi";
try {
  const saved = window.localStorage.getItem("nk_lang");
  if (saved === "en" || saved === "hi") activeLang = saved;
} catch {
  // Ignore storage errors
}

export function t(key, lang) {
  const code = lang || activeLang || "hi";
  return UI_STRINGS[code]?.[key] ?? UI_STRINGS.hi[key] ?? key;
}

export function pickName(obj, lang) {
  const code = lang || activeLang || "hi";
  if (!obj) return "";
  return code === "en" ? obj.name || obj.name_hi || "" : obj.name_hi || obj.name || "";
}

const LanguageContext = createContext({
  lang: "hi",
  setLang: () => {},
  toggleLang: () => {},
  tr: (hi) => hi,
  t: (key) => t(key, "hi"),
  pickName: (obj) => pickName(obj, "hi"),
});

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(activeLang);

  const setLang = useCallback((next) => {
    const valid = next === "en" ? "en" : "hi";
    activeLang = valid;
    setLangState(valid);
    try {
      window.localStorage.setItem("nk_lang", valid);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const valid = prev === "en" ? "hi" : "en";
      activeLang = valid;
      try {
        window.localStorage.setItem("nk_lang", valid);
      } catch {
        // Ignore storage errors
      }
      return valid;
    });
  }, []);

  useEffect(() => {
    activeLang = lang;
    document.documentElement.lang = lang === "en" ? "en" : "hi";
  }, [lang]);

  const tr = useCallback((hi, en) => (lang === "en" ? en : hi), [lang]);
  const tBound = useCallback((key) => t(key, lang), [lang]);
  const pickNameBound = useCallback((obj) => pickName(obj, lang), [lang]);

  return createElement(
    LanguageContext.Provider,
    {
      value: {
        lang,
        setLang,
        toggleLang,
        tr,
        t: tBound,
        pickName: pickNameBound,
      },
    },
    children,
  );
}

export function useLang() {
  return useContext(LanguageContext);
}
