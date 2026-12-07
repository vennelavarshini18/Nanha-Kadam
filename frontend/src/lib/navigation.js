export const CATEGORY_LABELS = {
  pregnant: { en: "Pregnant Women", hi: "गर्भवती महिलाएँ" },
  lactating: { en: "Lactating Mothers", hi: "स्तनपान कराने वाली माताएँ" },
  infant: { en: "Children (0–6 Months)", hi: "शिशु (0–6 माह)" },
  toddler: { en: "Children (6 Mon–3 Years)", hi: "बच्चे (6 माह–3 वर्ष)" },
  girls: { en: "3–6 Years Girls", hi: "बालिकाएँ (3–6 वर्ष)" },
  boys: { en: "3–6 Years Boys", hi: "बालक (3–6 वर्ष)" },
};

const TAB_LABELS = {
  QUEUE: { en: "Today", hi: "आज" },
  HOME_VISIT: { en: "Home Visits", hi: "गृह भेंट" },
  CENTRE: { en: "Centre", hi: "केंद्र" },
  ABHYAS: { en: "Practice", hi: "अभ्यास" },
  ALL: { en: "Beneficiaries", hi: "लाभार्थी" },
};

/**
 * Derive a localized "← Back to <Origin>" label from a navigation stack entry.
 */
export function getOriginLabel(entry) {
  if (!entry) {
    return { en: "Back to Home", hi: "मुख्य पृष्ठ पर वापस" };
  }

  if (entry.labelEn && entry.labelHi) {
    return {
      en: `Back to ${entry.labelEn}`,
      hi: `${entry.labelHi} पर वापस`,
    };
  }

  if (entry.sessionScope === "MUKHYA_SEVIKA" && entry.view?.screen === "HOME") {
    return {
      en: "Back to Supervisor Dashboard",
      hi: "सुपरवाइज़र डैशबोर्ड पर वापस",
    };
  }

  const screen = entry.view?.screen || "HOME";
  if (screen === "HOME") {
    const tab = entry.awwTab || "QUEUE";
    const catKey = entry.awwHomeState?.selectedCategory;
    if (tab === "ALL" && catKey && CATEGORY_LABELS[catKey]) {
      const cat = CATEGORY_LABELS[catKey];
      return {
        en: `Back to ${cat.en}`,
        hi: `${cat.hi} पर वापस`,
      };
    }
    const tabInfo = TAB_LABELS[tab] || TAB_LABELS.QUEUE;
    return {
      en: `Back to ${tabInfo.en}`,
      hi: `${tabInfo.hi} पर वापस`,
    };
  }

  if (screen === "DETAIL") {
    return {
      en: entry.subjectNameEn ? `Back to ${entry.subjectNameEn}` : "Back to Child Profile",
      hi: entry.subjectNameHi ? `${entry.subjectNameHi} पर वापस` : "शिशु प्रोफ़ाइल पर वापस",
    };
  }
  if (screen === "PREGNANT_DETAIL") {
    return {
      en: entry.subjectNameEn ? `Back to ${entry.subjectNameEn}` : "Back to Pregnant Woman",
      hi: entry.subjectNameHi ? `${entry.subjectNameHi} पर वापस` : "गर्भवती महिला प्रोफ़ाइल पर वापस",
    };
  }
  if (screen === "LACTATING_DETAIL") {
    return {
      en: entry.subjectNameEn ? `Back to ${entry.subjectNameEn}` : "Back to Lactating Mother",
      hi: entry.subjectNameHi ? `${entry.subjectNameHi} पर वापस` : "माँ प्रोफ़ाइल पर वापस",
    };
  }
  if (screen === "VHSND") {
    return { en: "Back to VHSND", hi: "VHSND पर वापस" };
  }
  if (screen === "ACTION") {
    return { en: "Back to Action", hi: "कार्रवाई पर वापस" };
  }

  return { en: "Back", hi: "वापस" };
}

export function pushNavSnapshot(stack, entry) {
  return [...(Array.isArray(stack) ? stack : []), entry];
}

export function popNavSnapshot(stack) {
  const arr = Array.isArray(stack) ? stack : [];
  if (arr.length === 0) {
    return { previous: null, nextStack: [] };
  }
  return {
    previous: arr[arr.length - 1],
    nextStack: arr.slice(0, -1),
  };
}
