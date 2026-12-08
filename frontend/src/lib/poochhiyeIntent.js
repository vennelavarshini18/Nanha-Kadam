import rules from "../../../config/poochhiye_intents.json" with { type: "json" };

const OP_TOPICS = new Set(["queue", "thr", "vaccines", "diarrhoea", "fever", "referrals", "visits", "readiness", "meals"]);
const monthWords = new Map(rules.monthWords.flatMap((words, age) => words.map((word) => [word, age])));
const months = new RegExp(`(?:^| )([0-9]{1,3}|${[...monthWords.keys()].join("|")}) (?:month|months|mahina|mahine|mahino|माह|महीना|महीने|महीनों|मंथ|मंथ्स)(?= |$)`, "u");
const weight = rules.weightCount;
const byWord = (groups) => new Map(Object.entries(groups).flatMap(([key, words]) => words.map((word) => [word, key])));
const operators = byWord(weight.comparisons);
const units = byWord(weight.units);
const unitToken = [...units.keys()].join("|");
const weightNumber = `[0-9]{1,6}(?:\\.[0-9]{1,3})?|${[...monthWords.keys()].join("|")}`;
const weightUnitInQuestion = new RegExp(`(?:[0-9]|^| )(?:${unitToken})(?: |$)`, "u");
const unclearUnit = new RegExp(`(^| )(${weightNumber})(?: ?(?:${weight.partialKgUnits.join("|")}))?(?= |$)`, "u");
const weightParts = {
  scopeEn: weight.scopeEn, scopeHi: weight.scopeHi, scopeHinglish: weight.scopeHinglish,
  comparison: `(?<comparison>${[...operators.keys()].join("|")})`,
  amount: `(?<number>${weightNumber}) ?(?<unit>${unitToken})`,
};
const weightPatterns = weight.patterns.map((pattern) => new RegExp(`^${pattern.replace(/\{(\w+)\}/g, (_, part) => weightParts[part])}$`, "u"));
const rosterQueries = new RegExp(`^(?:${rules.rosterQueries.join("|")})$`, "u");
export const guidelineTopics = rules.guidelineChunks;
export const weightCountCopy = (request) => request ? weight.labels[request.comparison] : weight.clarification;
export const weightUnitConfirmation = weight.unitConfirmation;

export function normalizeQuestion(question = "") {
  return question.normalize("NFKC").toLowerCase().replace(/[०-९]/g, (ch) => String(ch.charCodeAt(0) - 0x966))
    .replace(/[^\p{L}\p{M}\p{N}_.]+|(?<!\d)\.|\.(?!\d)/gu, " ").trim().replace(/\s+/g, " ");
}

const has = (text, words) => words.some((word) => ` ${text} `.includes(` ${word} `));

function requestedWeightCount(question, normalized) {
  if (/[-−<>=≤≥]\s*[\d०-९]|(?<![\d०-९])\.[\d०-९]/u.test(question.normalize("NFKC"))) return null;
  for (const pattern of weightPatterns) {
    const match = pattern.exec(normalized);
    if (!match) continue;
    const { number, unit, comparison } = match.groups;
    const amount = monthWords.get(number) ?? Number(number);
    if (amount > 0) return { comparison: operators.get(comparison), threshold_kg: amount / (units.get(unit) === "g" ? 1000 : 1) };
  }
  return null;
}

export function detectIntent(question) {
  const text = normalizeQuestion(question);
  const count = has(text, rules.countWords);
  const weightCount = count ? requestedWeightCount(question, text) : null;
  const weightSubject = count && has(text, weight.subjects);
  if (count && (weightCount || weightSubject || weightUnitInQuestion.test(text))) {
    let suggestedWeightQuestion = null;
    if (weightSubject && !weightCount) {
      const unit = /[\u0900-\u097f]/u.test(text) ? "किलो" : "kg";
      const candidate = text.replace(unclearUnit, `$1$2 ${unit}`);
      if (candidate !== text && requestedWeightCount(question, candidate)) suggestedWeightQuestion = candidate;
    }
    return { operational: new Set(["weight_count"]), clinical: new Set(), dangerSign: false, weightCount, suggestedWeightQuestion };
  }
  const topics = new Set(Object.entries(rules.topicWords).filter(([, words]) => has(text, words)).map(([topic]) => topic));
  const ward = has(text, rules.wardWords);
  const status = has(text, rules.statusWords);
  const children = has(text, rules.childWords);
  const guidance = has(text, rules.guidanceWords);
  const dangerSign = has(text, rules.dangerWords);
  if (!(ward || children || has(text, rules.queueWords))) topics.delete("queue");
  const operational = new Set();
  if (ward || status || ["queue", "readiness", "visits"].some((topic) => topics.has(topic))) {
    for (const topic of topics) if (OP_TOPICS.has(topic)) operational.add(topic);
    if (!operational.size && rosterQueries.test(text)) operational.add("queue");
  }
  if (dangerSign && ward) operational.add("fever");
  const unsupportedCount = count && (ward || children) && !operational.size && !guidance && !dangerSign;
  const clinical = new Set(!unsupportedCount && (!operational.size || guidance || dangerSign) ? [...topics].filter((topic) => topic in guidelineTopics) : []);
  return { operational, clinical, dangerSign };
}

export function requestedAgeMonths(question) {
  const text = normalizeQuestion(question);
  const result = months.exec(text);
  if (!result) return null;
  const age = monthWords.get(result[1]) ?? Number(result[1]);
  const before = text.slice(0, result.index).trimEnd();
  const after = text.slice(result.index + result[0].length).trimStart();
  const younger = ["under", "less than", "younger than", "below"].some((text) => before.endsWith(text))
    || ["से कम", "से छोटे", "se kam", "se chhote"].some((text) => after.startsWith(text));
  return younger ? Math.max(0, age - 1) : age;
}

export function requestedChildName(question) {
  const text = normalizeQuestion(question);
  const prefix = rules.childPrefixes.find((prefix) => text.startsWith(`${prefix} `));
  if (prefix) {
    const name = text.slice(prefix.length + 1);
    return prefix === "what problem does" ? name.replace(/ have$/, "") : name;
  }
  const suffix = rules.childSuffixes.find((suffix) => text.endsWith(` ${suffix}`));
  return suffix ? text.slice(0, -(suffix.length + 1)) : null;
}

export function spokenNameKey(name) {
  return normalizeQuestion(name).replace(/(^| )ब/g, "$1व").replace(/(^| )b(?=[a-z])/g, "$1v").replaceAll("aa", "a");
}
