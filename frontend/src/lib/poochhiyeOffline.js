import actions from "../../../content/action_library.json" with { type: "json" };
import { normalizeQuestion, requestedChildName, spokenNameKey, weightCountCopy, weightUnitConfirmation } from "./poochhiyeIntent.js";

const TIERS = { RED: ["लाल", "red"], YELLOW: ["पीला", "yellow"], GREEN: ["हरा", "green"] };
const FLAG_LABELS = {
  DANGER_SIGN: ["खतरे का दर्ज संकेत", "recorded danger-sign flag"],
  FLATLINE: ["वृद्धि ठहराव", "growth stagnation"],
  SILENT_DROPOFF: ["पोषाहार छूटना", "missed ration pickups"],
  HCM_DROPOFF: ["केंद्र का भोजन छूटना", "missed centre meals"],
  MISSED_VACCINE: ["बकाया टीका", "overdue vaccination"],
};
const actionTitles = new Map(actions.map((row) => [row.action_code, row]));
const DAY = 86_400_000;
const day = (value) => String(value || "").slice(0, 10);
const visible = (row, field, asof) => !row.deleted_at && day(row[field]) && day(row[field]) <= asof;
const names = (child) => [child.name_hi, child.name].filter(Boolean);
const childRef = (child) => ({ child_id: child.child_id, child_name: child.name, child_name_hi: child.name_hi });
const safeAnswer = (text, replacement) => text.replace(/outbreak|महामारी|प्रकोप/giu, replacement);

function answer({ wardId, facts, trace, lines, mode, refused = false, grounded = true }) {
  return { ward_id: wardId, ward_facts: facts, trace, mode, refused, grounded, citations: [],
    answer_hi: safeAnswer(lines.map(([hi]) => hi).join(" "), "संभावित क्लस्टर संकेत"),
    answer_en: safeAnswer(lines.map(([, en]) => en).join(" "), "possible cluster signal") };
}

function recordedActions(detail, asof) {
  return (detail.actions || []).filter((row) => visible(row, "created", asof)
    && (row.status === "OPEN" || day(row.resolved_at) > asof));
}

function answerChild({ name, childId, rows, wardId, asof }) {
  const exact = childId ? rows.filter(({ child }) => child.child_id === childId)
    : rows.filter(({ child }) => names(child).some((alias) => normalizeQuestion(alias) === name));
  const trace = [{ tool: "child_record", asof }];
  if (exact.length !== 1) {
    const first = spokenNameKey(name || "").split(" ")[0];
    const suggestions = exact.length || childId || !first ? exact : rows.filter(({ child }) =>
      names(child).some((alias) => spokenNameKey(alias).split(" ")[0] === first));
    const found = suggestions.length > 0;
    return answer({ wardId, trace, facts: { child_matches: suggestions.slice(0, 5).map(({ child }) => childRef(child)) },
      mode: found ? "CLARIFY_CHILD" : "REFUSED", refused: !found, grounded: false,
      lines: [found
        ? ["इस नाम का एक स्पष्ट मिलान नहीं मिला। सही बच्चे का नाम चुनें।", "I couldn’t match that name exactly. Choose the correct child to continue."]
        : ["इस नाम का रिकॉर्ड इस क्षेत्र में नहीं मिला। लाभार्थी सूची में नाम जाँचें।", "I couldn’t find that child in the records available to you. Check the beneficiary list for the saved name."]] });
  }
  const { child, risk, detail } = exact[0];
  const [nameHi, nameEn] = [child.name_hi || child.name || "बच्चा", child.name || child.name_hi || "Child"];
  const tier = Object.hasOwn(TIERS, risk?.tier) ? risk.tier : null;
  const flags = (risk?.l2Flags || []).filter((flag) => Object.hasOwn(FLAG_LABELS, flag));
  const action = recordedActions(detail, asof).sort(byPriority)[0];
  const title = actionTitles.get(action?.action_code);
  const lines = [[`${nameHi} का रिकॉर्ड मिला।`, `I found ${nameEn}'s record.`]];
  lines.push(tier ? [`दर्ज प्राथमिकता ${TIERS[tier][0]} है।`, `The recorded priority is ${TIERS[tier][1]}.`]
    : ["इस तारीख तक प्राथमिकता दर्ज नहीं है।", "There is no recorded priority as of this date."]);
  if (flags.length) lines.push([`रिकॉर्ड में ${flags.map((flag) => FLAG_LABELS[flag][0]).join(", ")} हैं।`,
    `The record flags: ${flags.map((flag) => FLAG_LABELS[flag][1]).join(", ")}.`]);
  if (title) lines.push([`अगला दर्ज काम: ${title.action_title_hi}।`, `Next recorded action: ${title.action_title_en}.`]);
  return answer({ wardId, trace, lines, mode: "CHILD_RECORD", facts: { child_record: {
    ...childRef(child), tier, flags, action_code: action?.action_code || null,
  } } });
}

const rank = { RED: 0, YELLOW: 1, GREEN: 2 };
function byPriority(a, b) {
  return (rank[a.tier] ?? 3) - (rank[b.tier] ?? 3) || String(a.due || "").localeCompare(String(b.due || ""));
}

function latestRecordedWeight(measurements, asof) {
  let latest = null;
  let latestKey = "";
  for (const row of measurements) {
    if (!visible(row, "date", asof) || row.is_practice || !Number.isFinite(row.weight_kg) || row.weight_kg <= 0) continue;
    const timestamp = Date.parse(row.measured_at);
    const measuredAt = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : "";
    const key = [day(row.date), measuredAt, row.meas_id].join("\u0000");
    if (key > latestKey) {
      latest = row;
      latestKey = key;
    }
  }
  return latest?.weight_kg;
}

function answerWeightCount(request, rows, wardId, asof) {
  if (!request) return answer({ wardId, facts: {}, trace: [], mode: "REFUSED", refused: true, grounded: false, lines: [weightCountCopy(null)] });
  const { comparison, threshold_kg: limit } = request;
  const operators = {
    lt: (weight) => weight < limit, lte: (weight) => weight <= limit,
    gt: (weight) => weight > limit, gte: (weight) => weight >= limit,
  };
  const weights = rows.map(({ detail }) => latestRecordedWeight(detail.measurements || [], asof)).filter(Number.isFinite);
  const active = rows.length;
  const measured = weights.length;
  const matched = weights.filter(operators[comparison]).length;
  const [compareHi, compareEn] = weightCountCopy(request);
  const lines = [];
  if (!active) lines.push(["इस तारीख तक कोई सक्रिय बच्चा दर्ज नहीं है।", "No active children are recorded as of this date."]);
  else if (!measured) lines.push([
    `इस तारीख तक ${active} सक्रिय बच्चों में से किसी का वजन दर्ज नहीं है।`,
    `None of the ${active} active children have a recorded weight as of this date.`,
  ]);
  else {
    const countHi = matched === 1 ? "1 बच्चे" : `${matched} बच्चों`;
    const countEn = matched === 1 ? "1 child weighs" : `${matched} children weigh`;
    lines.push([
      `नवीनतम दर्ज वजन के अनुसार, ${countHi} का वजन ${limit} किलो ${compareHi} है। ${active} सक्रिय बच्चों में से ${measured} का वजन दर्ज है।`,
      `Using the latest recorded weights, ${countEn} ${compareEn} ${limit} kg. Weight is recorded for ${measured} of ${active} active children.`,
    ]);
  }
  return answer({ wardId, facts: { weight_count: {
    ...request, active_children: active, measured_children: measured, matching_children: matched,
  } }, trace: [{ tool: "weight_count", asof }], lines, mode: "WARD_FACTS" });
}

export function answerLocalWard({ question, intent, childId, wardId, asof, localContext }) {
  if (!localContext || !asof) return null;
  const rows = (localContext.evaluatedChildren || []).filter(({ child }) => child && !child.is_practice && !child.deleted_at
    && (!wardId || child.ward_id === wardId) && (!day(child.dob) || day(child.dob) <= asof)
    && (!day(child.enrolled_at) || day(child.enrolled_at) <= asof))
    .map(({ child, risk }) => ({ child, risk: !risk?.asof || day(risk.asof) <= asof ? risk : null,
      detail: localContext.detailsMap?.[child.child_id] || {} }));
  const name = requestedChildName(question);
  if (childId) return answerChild({ name, childId, rows, wardId, asof });
  const topics = intent.operational;
  if (intent.suggestedWeightQuestion) return {
    ...answer({ wardId, facts: {}, trace: [], lines: [weightUnitConfirmation], mode: "CLARIFY_WEIGHT", grounded: false }),
    suggested_question: intent.suggestedWeightQuestion,
  };
  if (topics.has("weight_count")) return answerWeightCount(intent.weightCount, rows, wardId, asof);
  if (name) return answerChild({ name, childId, rows, wardId, asof });
  if (!topics.size) return null;
  const facts = {};
  const lines = [];
  if (["queue", "referrals", "visits", "meals"].some((topic) => topics.has(topic))) {
    const counts = { RED: 0, YELLOW: 0, GREEN: 0 };
    const actions = rows.flatMap(({ child, detail }) => recordedActions(detail, asof).map((row) => ({ ...row, ...childRef(child) }))).sort(byPriority);
    for (const { risk } of rows) if (Object.hasOwn(counts, risk?.tier)) counts[risk.tier] += 1;
    const snapshot = { active_children: rows.length, tier_counts: counts, unassessed_children: rows.length - Object.values(counts).reduce((a, b) => a + b, 0),
      open_actions: actions.length, overdue_actions: actions.filter((row) => day(row.due) < asof).length,
      top_actions: actions.slice(0, 3).map(({ child_id, child_name, child_name_hi, tier, trigger, action_code, due }) => ({ child_id, child_name, child_name_hi, tier, trigger, action_code, due })) };
    facts.ward_snapshot = snapshot;
    if (!rows.length) lines.push(["इस तारीख तक कोई सक्रिय बच्चा दर्ज नहीं है।", "No active children are recorded as of this date."]);
    else if (topics.has("queue")) {
      lines.push([`${rows.length} बच्चों में ${counts.RED} लाल, ${counts.YELLOW} पीले और ${counts.GREEN} हरे दर्ज हैं।`,
        `Among ${rows.length} children, ${counts.RED} are red, ${counts.YELLOW} yellow and ${counts.GREEN} green.`]);
      lines.push([`${snapshot.open_actions} काम खुले हैं, इनमें ${snapshot.overdue_actions} बकाया हैं।`,
        `There are ${snapshot.open_actions} open actions, including ${snapshot.overdue_actions} overdue.`]);
    }
    if (topics.has("meals")) {
      snapshot.meals_recorded = rows.flatMap(({ detail }) => detail.attendance || []).filter((row) => !row.deleted_at && day(row.date) === asof && row.hcm_taken).length;
      lines.push([`दर्ज गर्म भोजन: ${snapshot.meals_recorded}।`, `There are ${snapshot.meals_recorded} recorded hot meals.`]);
    }
    if (topics.has("visits")) {
      snapshot.pending_visits = rows.flatMap(({ detail }) => detail.visits || []).filter((row) => visible(row, "planned", asof) && (!row.actual || day(row.actual) > asof)).length;
      lines.push([`बाकी गृह भेंट: ${snapshot.pending_visits}।`, `There are ${snapshot.pending_visits} pending home visits.`]);
    }
    if (topics.has("referrals")) {
      snapshot.open_referrals = rows.flatMap(({ detail }) => detail.referrals || []).filter((row) => visible(row, "created", asof)
        && (day(row.discharged_on) > asof || ["GENERATED", "SENT", "ADMITTED"].includes(row.status))).length;
      lines.push([`खुले रेफरल: ${snapshot.open_referrals}।`, `There are ${snapshot.open_referrals} open referrals.`]);
    }
  }
  if (topics.has("thr")) {
    const supply = { collected: 0, stockout: 0, family_absent: 0 };
    for (const { detail } of rows) {
      for (const row of detail.thr || []) {
        if (row.deleted_at || row.entitled === false || !row.period || row.period > asof) continue;
        if (row.collected && (!row.collected_on || day(row.collected_on) <= asof)) supply.collected += 1;
        else if (!row.collected && row.miss_reason === "STOCKOUT") supply.stockout += 1;
        else if (!row.collected && row.miss_reason === "FAMILY_ABSENT") supply.family_absent += 1;
      }
    }
    const reports = (localContext.supplyReports || []).filter((row) => (!wardId || row.ward_id === wardId)
      && visible(row, "reported_at", asof) && row.month <= asof && row.status === "OPEN");
    facts.thr_supply = { ...supply, open_report_count: reports.length,
      open_reports: reports.slice(0, 3).map(({ kind, reported_at }) => ({ kind, reported_at })) };
    lines.push([`पोषाहार: ${supply.collected} बार लिया गया, ${supply.stockout} बार स्टॉक नहीं था और ${supply.family_absent} बार परिवार अनुपस्थित था।`,
      `Rations: ${supply.collected} collected, ${supply.stockout} missed due to stockouts and ${supply.family_absent} due to family absence.`]);
  }
  if (["vaccines", "diarrhoea", "fever"].some((topic) => topics.has(topic))) {
    const recentDay = new Date(Date.parse(asof) - 13 * DAY).toISOString().slice(0, 10);
    const health = { overdue_doses: 0, overdue_children_count: 0, overdue_children: [], recent_fever: 0,
      recent_diarrhoea: 0, danger_sign_flags: 0, hcm_dropoff_flags: 0 };
    for (const { child, detail, risk } of rows) {
      const overdue = (detail.immunisation || []).filter((row) => visible(row, "due", asof) && day(row.due) < asof
        && row.status === "OVERDUE" && (!row.given || day(row.given) > asof)).length;
      if (overdue) {
        health.overdue_doses += overdue;
        health.overdue_children_count += 1;
        if (health.overdue_children.length < 3) health.overdue_children.push({ ...childRef(child), overdue_doses: overdue });
      }
      for (const row of detail.illness || []) {
        if (!visible(row, "start", asof) || day(row.start) < recentDay) continue;
        if (row.type === "FEVER") health.recent_fever += 1;
        if (row.type === "DIARRHOEA") health.recent_diarrhoea += 1;
      }
      if (risk?.l2Flags?.includes("DANGER_SIGN")) health.danger_sign_flags += 1;
      if (risk?.l2Flags?.includes("HCM_DROPOFF")) health.hcm_dropoff_flags += 1;
    }
    facts.vaccine_illness = health;
    if (topics.has("vaccines")) {
      lines.push([`${health.overdue_children_count} बच्चों के ${health.overdue_doses} टीके बकाया दर्ज हैं।`,
        `${health.overdue_doses} overdue doses are recorded across ${health.overdue_children_count} children.`]);
      if (health.overdue_children.length) lines.push([
        `सूची में शामिल बच्चे: ${health.overdue_children.map((row) => row.child_name_hi || row.child_name || "बच्चा").join(", ")}।`,
        `Children on the list include ${health.overdue_children.map((row) => row.child_name || row.child_name_hi || "child").join(", ")}.`,
      ]);
    }
    if (topics.has("fever") || topics.has("diarrhoea")) lines.push([
      `हाल के रिकॉर्ड में बुखार के ${health.recent_fever} और दस्त के ${health.recent_diarrhoea} मामले हैं।`,
      `Recent records show ${health.recent_fever} fever entries and ${health.recent_diarrhoea} diarrhoea entries.`,
    ]);
  }
  if (!lines.length) return null;
  return answer({ wardId, facts, trace: Object.keys(facts).map((tool) => ({ tool, asof })), lines: lines.slice(0, 3), mode: "WARD_FACTS" });
}
