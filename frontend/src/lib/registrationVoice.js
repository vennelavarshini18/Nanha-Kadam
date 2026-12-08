import names from "../../../content/names_synthetic.json" with { type: "json" };

const spellings = new Map(Object.values(names).flat().filter(({ en, hi }) => en && hi)
  .map(({ en, hi }) => [en.toLowerCase(), hi]));
const vowels = {
  aa: ["आ", "ा"], ai: ["ऐ", "ै"], au: ["औ", "ौ"], ee: ["ई", "ी"], ii: ["ई", "ी"],
  oo: ["ऊ", "ू"], uu: ["ऊ", "ू"], a: ["अ", ""], i: ["इ", "ि"], u: ["उ", "ु"],
  e: ["ए", "े"], o: ["ओ", "ो"],
};
const consonants = {
  chh: "छ", ksh: "क्ष", kh: "ख", gh: "घ", ch: "च", jh: "झ", th: "थ", dh: "ध",
  ph: "फ", bh: "भ", sh: "श", k: "क", q: "क़", g: "ग", c: "क", j: "ज", t: "त",
  d: "द", n: "न", p: "प", f: "फ़", b: "ब", m: "म", y: "य", r: "र", l: "ल",
  v: "व", w: "व", s: "स", h: "ह", z: "ज़", x: "क्स",
};

export function hindiName(name = "") {
  return name.trim().replace(/[a-z]+/gi, (part) => {
    const word = part.toLowerCase();
    if (spellings.has(word)) return spellings.get(word);
    const tokens = word.match(/chh|ksh|kh|gh|ch|jh|th|dh|ph|bh|sh|aa|ai|au|ee|ii|oo|uu|./g);
    let result = "";
    let pending = false;
    for (const [index, token] of tokens.entries()) {
      if (vowels[token]) {
        result += token === "a" && index === tokens.length - 1 && pending
          ? "ा" : vowels[token][pending ? 1 : 0];
        pending = false;
      } else {
        result += (pending ? "्" : "") + (consonants[token] || token);
        pending = true;
      }
    }
    return result;
  }).slice(0, 120);
}

const numberWords = `शून्य एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस
बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस
चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ
साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी
अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पंचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे सौ`;
const numbers = new Map(numberWords.split(/\s+/).map((word, value) => [word, value]));
for (const [word, value] of [["पांच", 5], ["छः", 6], ["जीरो", 0], ["डेढ़", 1.5], ["ढाई", 2.5]]) numbers.set(word, value);
const months = "जनवरी फरवरी मार्च अप्रैल मई जून जुलाई अगस्त सितंबर अक्टूबर नवंबर दिसंबर".split(" ");

function numeric(text) {
  if (numbers.has(text)) return numbers.get(text);
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  const half = text.match(/^(?:साढ़े|साढ़े)\s+(\S+)$/);
  if (half) {
    const whole = numeric(half[1]);
    return whole !== null && Number.isInteger(whole) ? whole + 0.5 : null;
  }
  const compound = text.match(/^(\S+)\s+(ह[ज़ज]+ार|सौ)(?:\s+(.*))?$/u);
  if (compound) {
    const head = numeric(compound[1]);
    const tail = compound[3] ? numeric(compound[3]) : 0;
    if (head !== null && tail !== null) return head * (compound[2] === "सौ" ? 100 : 1000) + tail;
  }
  const [whole, fraction, extra] = text.split(/\s*(?:दशमलव|पॉइंट|प्वाइंट|point)\s*/i);
  const head = numbers.get(whole) ?? (/^\d+$/.test(whole) ? Number(whole) : null);
  if (head === null || !fraction || extra !== undefined) return null;
  const digits = fraction.split(/\s+/).map((word) => /^\d+$/.test(word) ? word : numbers.get(word));
  if (digits.some((digit) => digit === undefined || !/^\d+$/.test(String(digit)))) return null;
  return Number(`${head}.${digits.join("")}`);
}

function spokenDate(text) {
  const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  const local = text.match(/^(\d{1,2})\s*[-/. ]\s*(\d{1,2})\s*[-/. ]\s*(\d{4})$/);
  const named = text.match(/^(\S+)\s+(\S+)\s+(.+)$/u);
  const monthName = named?.[2].replace("फ़", "फ").replace("सितम्बर", "सितंबर")
    .replace("नवम्बर", "नवंबर").replace("दिसम्बर", "दिसंबर");
  const [year, month, day] = iso ? iso.slice(1).map(Number) : local ? local.slice(1).map(Number).reverse() :
    named ? [numeric(named[3]), months.indexOf(monthName) + 1, numeric(named[1])] : [];
  if (!year || year < 1900 || year > 9999 || !month || !day) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCDate() === day && date.getUTCMonth() === month - 1 ? date.toISOString().slice(0, 10) : null;
}

const choices = {
  gender: { F: /^(लड़की|लड़की|बालिका|girl|female)$/i, M: /^(लड़का|लड़का|बालक|boy|male)$/i },
  water: { PIPED: /^(नल|नल का पानी|tap|piped water)$/i, HAND_PUMP: /^(हैंड ?पंप|हैंड ?पम्प|hand pump)$/i, WELL: /^(कुआ[ँं]|कुएँ का पानी|well)$/i, OTHER: /^(अन्य|other)$/i },
  sanitation: { PRIVATE_TOILET: /^(घर का शौचालय|निजी शौचालय|private toilet)$/i, SHARED_TOILET: /^(साझा शौचालय|shared toilet)$/i, NO_TOILET: /^(शौचालय नहीं(?: है)?|no toilet)$/i },
  verified: { yes: /^(हाँ|हां|जी हाँ|yes)$/i, no: /^(नहीं|नही|no)$/i },
  vaccineReview: {
    RECORDED: /^(टीके दर्ज हैं|completed doses recorded)$/i,
    NONE: /^(कोई टीका दर्ज नहीं(?: है)?|no doses recorded)$/i,
  },
  illnessReview: { REPORTED: /^(हाँ|हां|yes)$/i, NONE: /^(नहीं|नही|no)$/i },
};
choices.oedema = { yes: /^(हाँ|हां|yes|सूजन है)$/i, no: /^(नहीं|नही|no|सूजन नहीं(?: है)?)$/i };

export function parseRegistrationVoice(field, transcript, bounds) {
  const text = transcript.normalize("NFC").replace(/[०-९]/g, (digit) => String("०१२३४५६७८९".indexOf(digit)))
    .trim().replace(/[।,.!?]+$/u, "").trim();
  if (!text) return null;
  if (["name", "mother", "guardian"].includes(field)) return /\p{L}/u.test(text) ? text.slice(0, 120) : null;
  if (field === "dob" || field === "measuredDate") return spokenDate(text);
  if (field === "phone") {
    const digits = text.replace(/^\+\s*/, "").split(/[\s()-]+/).map((part) =>
      /^\d+$/.test(part) ? part : numbers.has(part) && Number.isInteger(numbers.get(part)) ? String(numbers.get(part)) : "?").join("");
    return /^\d{10,15}$/.test(digits) ? (text.startsWith("+") ? "+" : "") + digits : null;
  }
  if (choices[field]) return Object.entries(choices[field]).find(([, pattern]) => pattern.test(text))?.[0] ?? null;
  if (!bounds) return null;
  const decimal = numeric(text.replace(/\s*(किलो(?:ग्राम)?|किग्रा|kg|सेमी|सेंटीमीटर|cm)\.?$/i, ""));
  return decimal !== null && decimal >= bounds[0] && decimal <= bounds[1] ? decimal.toFixed(1) : null;
}
