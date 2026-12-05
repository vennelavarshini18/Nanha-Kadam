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
    languageLabel: "भाषा",
    languageHi: "हिन्दी",
    languageEnSoon: "English · जल्द आ रहा है",
    demoReset: "डेमो रीसेट",
    switchRole: "भूमिका बदलें",
    prototypeNotice: "प्रोटोटाइप · नमूना डेटा",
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
};

export function t(key, lang = "hi") {
  return UI_STRINGS[lang]?.[key] ?? UI_STRINGS.hi[key] ?? key;
}
