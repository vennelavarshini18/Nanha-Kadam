import { indiaDate } from "./calendarDate.js";

const flags = {
  FLATLINE: ["Flatline", "वजन में कम बढ़त", "recent weight gain was low", "वजन की बढ़त धीमी है"],
  SILENT_DROPOFF: ["Missed ration pickup", "राशन छूटा", "take-home ration pickups were missed", "राशन लेना छूटा"],
  HCM_DROPOFF: ["Centre absences", "केंद्र पर अनुपस्थिति", "the child missed several days at the centre", "बच्चा कई दिनों तक केंद्र पर नहीं आया"],
  MISSED_VACCINE: ["Overdue vaccination", "बकाया टीका", "a scheduled vaccination is overdue", "एक निर्धारित टीका समय से बाकी है"],
  DANGER_SIGN: ["Lethargy", "सुस्ती", "lethargy was recorded as a danger sign", "सुस्ती खतरे के संकेत के रूप में दर्ज है"],
  SAM_OEDEMA: ["Bilateral oedema", "दोनों पैरों में सूजन", "swelling in both feet was recorded", "दोनों पैरों में सूजन दर्ज है"],
  SAM_MUAC: ["Very low arm circumference", "बाँह का घेरा बहुत कम", "the upper-arm measurement is very low", "बाँह का घेरा बहुत कम है"],
  MAM_MUAC: ["Low arm circumference", "बाँह का घेरा कम", "the upper-arm measurement is low", "बाँह का घेरा कम है"],
  SAM_WHZ: ["Very low weight for height", "लंबाई के हिसाब से वजन बहुत कम", "weight is very low for the child's length or height", "लंबाई या ऊँचाई के हिसाब से वजन बहुत कम है"],
  MAM_WHZ: ["Low weight for height", "लंबाई के हिसाब से वजन कम", "weight is low for the child's length or height", "लंबाई या ऊँचाई के हिसाब से वजन कम है"],
  EARLY_DRIFT: ["Early risk signal", "शुरुआती जोखिम संकेत", "the growth risk score flagged an early concern", "वृद्धि के जोखिम स्कोर में शुरुआती चिंता दिखी है"],
};

const tiers = {
  RED: ["Urgent", "तुरंत ध्यान दें"],
  YELLOW: ["Watch", "नज़र रखें"],
  GREEN: ["Healthy", "ठीक है"],
};

function dateValue(value) {
  const iso = typeof value === "string" ? value.slice(0, 10) : null;
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

function formatDate(iso, lang, month = "long") {
  return new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-GB", {
    day: "numeric", month, year: "numeric", timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));
}

export function formatBriefingForSpeech(text, lang = "en") {
  const hi = lang === "hi";
  const expanded = {
    WHZ: hi ? "लंबाई के हिसाब से वजन का मानक स्कोर" : "weight for height z score",
    THR: hi ? "घर ले जाने वाला राशन" : "take home ration",
    MUAC: hi ? "बाँह का घेरा" : "upper arm circumference",
    HCM: hi ? "केंद्र का गरम भोजन" : "hot cooked meal",
    ANM: hi ? "सहायक नर्स दाई" : "auxiliary nurse midwife",
    PHC: hi ? "प्राथमिक स्वास्थ्य केंद्र" : "primary health centre",
    NRC: hi ? "पोषण पुनर्वास केंद्र" : "nutrition rehabilitation centre",
    AWW: hi ? "आँगनवाड़ी कार्यकर्ता" : "Anganwadi worker",
  };
  let spoken = text
    .replace(/(?<!\d)(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/g,
      (_, iso) => dateValue(iso) ? formatDate(iso, lang) : iso.replace(/-/g, " "))
    .replace(/\b(WHZ|THR|MUAC|HCM|ANM|PHC|NRC|AWW)\b/gi, (_, key) => expanded[key.toUpperCase()])
    .replace(/\btake-home\b/gi, "take home")
    .replace(/([\d०-९]+(?:\.[\d०-९]+)?)\s*(kilograms?|kgs?|किलोग्राम|किग्रा|किलो)(?![\p{L}\p{M}])/giu,
      (_, n) => `${n} ${hi ? "किलो" : n === "1" ? "kilogram" : "kilograms"}`)
    .replace(/([\d०-९]+(?:\.[\d०-९]+)?)\s*(centimet(?:ers?|res?)|cm|सेंटीमीटर|सेमी)(?![\p{L}\p{M}])/giu,
      (_, n) => `${n} ${hi ? "सेंटीमीटर" : n === "1" ? "centimetre" : "centimetres"}`)
    .replace(/(^|\s)[−-](?=\d)/g, `$1${hi ? "ऋण " : "minus "}`)
    .replace(/(?<=\d)\s*[-–]\s*(?=\d)/g, hi ? " से " : " to ")
    .replace(/\s*([—–•·]|->|→)\s*/g, (symbol) => /→|->/.test(symbol) ? (hi ? " से " : " to ") : ", ")
    .replace(/\s*\/\s*/g, hi ? " या " : " or ")
    .replace(/[“”]/g, "")
    .replace(/\s+/g, " ").trim();
  if (hi) {
    spoken = spoken.replace(/([\d०-९]+)\.([\d०-९]+)/g, (_, whole, fraction) =>
      `${whole} दशमलव ${[...fraction].join(" ")}`);
  }
  return spoken;
}

function excerpt(value, maxWords) {
  const text = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  // Keep free text inside a single spoken sentence and indicate a shortened quote.
  const words = text.replace(/[!?।]+|\.(?!\d)/g, ",").replace(/[,\s]+$/, "").split(/\s+/);
  const shortened = words.length > maxWords;
  return { text: words.slice(0, maxWords).join(" ").replace(/,$/, ""), shortened };
}

export function buildVisitBriefing(child, measurements = [], risk, followups = [], {
  lang = "en", asof = indiaDate(), visits = [], actions = [],
} = {}) {
  const hi = lang === "hi";
  const t = (en, hindi) => hi ? hindi : en;
  const sentences = [];
  const sources = [];
  const name = (hi ? child?.name_hi : child?.name) || child?.name || child?.name_hi || t("This child", "यह बच्चा");
  const sameChild = (row) => row && !row.deleted_at && (!row.child_id || row.child_id === child?.child_id);
  const availableOn = (value) => {
    const day = dateValue(value);
    return day && day <= asof ? day : null;
  };
  const clean = measurements.filter((row) => sameChild(row) && !row.dq_flagged
    && Number.isFinite(row.weight_kg) && row.weight_kg > 0 && availableOn(row.date))
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.measured_at || "").localeCompare(String(a.measured_at || ""))
      || String(b.meas_id || "").localeCompare(String(a.meas_id || "")));
  const [latest, previous] = clean;
  const [visit] = visits.filter((row) => sameChild(row) && availableOn(row.actual))
    .sort((a, b) => b.actual.localeCompare(a.actual));
  const addSource = (id, label) => sources.push({ id, label });

  const trigger = flags[risk?.trigger];
  if (tiers[risk?.tier] && (risk.tier !== "GREEN" || latest)) {
    const [enTier, hiTier] = tiers[risk.tier];
    const secondaryCode = risk.tier !== "GREEN" && ["FLATLINE", "SILENT_DROPOFF"].includes(risk.trigger)
      ? ["FLATLINE", "SILENT_DROPOFF"].find((code) => code !== risk.trigger && risk.l2Flags?.includes(code)) : null;
    if (trigger) {
      const secondary = secondaryCode ? flags[secondaryCode] : null;
      const status = risk.tier === "YELLOW" ? "is on Watch" : `is in the ${enTier} category`;
      sentences.push(t(
        `${name} ${status} because ${trigger[2]}${secondary ? ` and ${secondary[2]}` : ""}.`,
        `${name} के लिए ${hiTier}, क्योंकि ${trigger[3]}${secondary ? ` और ${secondary[3]}` : ""}।`,
      ));
      for (const code of [risk.trigger, secondaryCode].filter(Boolean)) {
        addSource(`risk:${code}`, t(`Risk Flag · ${flags[code][0]}`, `जोखिम संकेत · ${flags[code][1]}`));
      }
    } else {
      sentences.push(t(`${name} is currently in the ${enTier} category.`, `${name} की वर्तमान श्रेणी है, ${hiTier}।`));
      addSource(`risk:${risk.tier}`, t(`Risk assessment · ${enTier}`, `जोखिम आकलन · ${hiTier}`));
    }
  }

  if (latest) {
    const weight = latest.weight_kg;
    const sameDay = previous?.date === latest.date;
    if (previous) {
      const direction = weight > previous.weight_kg ? t("up from", "से अधिक") :
        weight < previous.weight_kg ? t("down from", "से कम") : t("unchanged from", "के बराबर");
      if (sameDay && !(latest.measured_at && previous.measured_at && latest.measured_at !== previous.measured_at)) {
        sentences.push(t(`Two readings on ${latest.date} show ${weight} kg and ${previous.weight_kg} kg.`,
          `${latest.date} के दो मापों में ${weight} किलो और ${previous.weight_kg} किलो दर्ज हैं।`));
      } else {
        const prevDate = sameDay ? "earlier that day" : `on ${previous.date}`;
        sentences.push(t(
          `On ${latest.date}, weight was ${weight} kg, ${direction} ${previous.weight_kg} kg ${prevDate}.`,
          `${latest.date} को वजन ${weight} किलो था, ${sameDay ? "उसी दिन के पिछले" : `${previous.date} के`} ${previous.weight_kg} किलो ${direction}।`,
        ));
      }
    } else {
      sentences.push(t(`The last recorded weight was ${weight} kg on ${latest.date}.`, `आखिरी बार ${latest.date} को वजन ${weight} किलो दर्ज हुआ।`));
    }
    for (const [index, reading] of [latest, previous].filter(Boolean).entries()) {
      const day = formatDate(reading.date, lang, "short");
      const value = sameDay ? t(` · ${reading.weight_kg} kg`, ` · ${reading.weight_kg} किलो`) : "";
      addSource(`measurement:${reading.meas_id || index}`, t(`Measurement · ${day}${value}`, `माप · ${day}${value}`));
    }
  } else if (visit) {
    const day = dateValue(visit.actual);
    sentences.push(t(`The last completed home visit was on ${day}.`, `पिछली गृह भेंट ${day} को हुई।`));
    addSource(`visit:${visit.visit_id || day}`, t(`Visit · ${formatDate(day, lang, "short")}`, `भेंट · ${formatDate(day, lang, "short")}`));
  }

  const isRecorded = (row) => sameChild(row) && (!dateValue(row.updated_at) || availableOn(row.updated_at));
  const open = followups.find((item) => !isRecorded(item.CONFIRMED)
    && (isRecorded(item.ASSIGNED) || (isRecorded(item.REPORTED) && (item.REPORTED.task || item.REPORTED.due))));
  const report = open?.REPORTED;
  const assignment = isRecorded(open?.ASSIGNED) ? open.ASSIGNED : null;
  const task = assignment || report;
  const action = !task ? actions.find((row) => sameChild(row) && row.status === "OPEN" && dateValue(row.due)
    && (!dateValue(row.created) || availableOn(row.created))) : null;
  const entry = task || action;
  const due = dateValue(entry?.due) || dateValue(report?.due);
  const latestReportNote = followups.map((item) => item.REPORTED)
    .find((row) => isRecorded(row) && typeof row.note === "string" && row.note.trim());
  const visitWithNote = typeof visit?.note === "string" && visit.note.trim() ? visit : null;
  const noteRow = visitWithNote && (!latestReportNote || dateValue(visitWithNote.actual) >= dateValue(latestReportNote.updated_at))
    ? visitWithNote : latestReportNote;
  const actionTitle = action?.action_code && action.action_code === risk?.action?.action_code
    ? t(risk.action.action_title_en, risk.action.action_title_hi) : null;
  const taskText = excerpt(task?.task || report?.task || actionTitle, noteRow ? 8 : 12);
  const prompt = risk?.tier === "RED"
    ? t("Today, check the urgent care plan and confirm the next step with the family.",
      "आज तत्काल देखभाल की योजना देखें और अगला कदम पक्का करें।")
    : [risk?.trigger, ...(risk?.l2Flags || [])].includes("SILENT_DROPOFF")
      ? t("Today, confirm ration receipt and record a fresh weight.",
        "आज राशन की पुष्टि करें और वजन दर्ज करें।")
      : entry
        ? t("Today, confirm the follow-up with the family and record what was done.",
          "आज परिवार से फॉलो-अप की पुष्टि करें और पूरा काम दर्ज करें।")
        : t("Today, record a fresh weight reading and review it with the family.",
          "आज नया वजन दर्ज करें और परिवार के साथ माप देखें।");
  if (entry && (taskText.text || due)) {
    const overdue = due && due < asof;
    const when = due ? (overdue ? t(`, overdue since ${due}`, `, ${due} से लंबित`)
      : t(`, due ${due}`, `, नियत तारीख ${due}`)) : "";
    if (taskText.text) {
      const spokenTask = taskText.shortened ? `${taskText.text}…` : taskText.text;
      const intro = assignment ? t("The assigned follow-up reads", "तय काम है")
        : t("The recorded follow-up reads", "दर्ज काम है");
      sentences.push(`${intro}, “${spokenTask}”${when}${t(".", "।")}`);
    } else {
      sentences.push(t(`There is an open action${when}.`, `एक कार्रवाई बाकी है${when}।`));
    }
    const whenTag = due ? t(` · Due ${formatDate(due, lang, "short")}`, ` · नियत ${formatDate(due, lang, "short")}`) : "";
    addSource(`followup:${entry.event_id || entry.action_id || entry.followup_id || due}`,
      t(`${task ? "Follow-up" : "Open action"}${whenTag}`, `${task ? "फॉलो-अप" : "बाकी कार्रवाई"}${whenTag}`));
  }

  const spokenWords = formatBriefingForSpeech([...sentences, prompt].join(" "), lang).split(/\s+/).length;
  const note = excerpt(noteRow?.note, Math.max(3, Math.min(10, 75 - spokenWords - 5)));
  if (note.text) {
    const noteDate = dateValue(noteRow.actual || noteRow.updated_at);
    const intro = note.shortened ? t("The visit note begins", "भेंट का नोट शुरू होता है") : t("The visit note says", "भेंट में दर्ज है");
    sentences.push(`${intro}, “${note.text}${note.shortened ? "…" : ""}”${t(".", "।")}`);
    addSource(`note:${noteRow.event_id || noteRow.visit_id || noteDate}`, t(
      `Visit note${noteDate ? ` · ${formatDate(noteDate, lang, "short")}` : ""}`,
      `भेंट का नोट${noteDate ? ` · ${formatDate(noteDate, lang, "short")}` : ""}`,
    ));
  }

  if (sentences.length) sentences.push(prompt);

  const displayText = sentences.join(" ").replace(/\b\d{4}-\d{2}-\d{2}\b/g,
    (day) => dateValue(day) ? formatDate(day, lang) : day);
  return { displayText, speechText: formatBriefingForSpeech(sentences.join(" "), lang), sources };
}
