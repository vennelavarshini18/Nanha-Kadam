import { useRef, useState } from "react";
import { ArrowLeft, MapPin, Mic } from "lucide-react";
import { createUuid36 } from "../db/dexie.js";
import { indiaDate } from "../lib/calendarDate.js";
import { useLang } from "../lib/i18n.js";
import { useFieldSpeech } from "../lib/fieldAssist.js";
import { captureDoorstep, eligibleDoses, ILLNESS_CHOICES, saveRegistration } from "../lib/registration.js";
import { hindiName, parseRegistrationVoice } from "../lib/registrationVoice.js";
import { ageDaysFromDob, LENGTH_TO_HEIGHT_AGE_DAYS, validateMeasurementPlausibility } from "../lib/riskEngine.js";

const fieldClass = "w-full rounded-xl border border-[#DDD6CD] bg-white p-3 min-h-11";
const actionClass = "rounded-xl bg-[#0F4C45] text-white px-4 py-3 min-h-11 font-semibold disabled:opacity-60";

function Field({ label, children, voice }) {
  return <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
    <label className="grid gap-1.5 font-medium"><span>{label}</span>{children}</label>
    {voice}
  </div>;
}

const waterChoices = [
  ["PIPED", "नल", "Piped water"], ["HAND_PUMP", "हैंडपंप", "Hand pump"],
  ["WELL", "कुआँ", "Well"], ["OTHER", "अन्य", "Other"],
];
const sanitationChoices = [
  ["PRIVATE_TOILET", "घर का शौचालय", "Private toilet"],
  ["SHARED_TOILET", "साझा शौचालय", "Shared toilet"],
  ["NO_TOILET", "शौचालय नहीं है", "No toilet"],
];

const measurementVoiceFields = new Set(["weight", "height", "muac", "oedema"]);

export default function ChildRegistration({ ward, session, onBack, onSaved }) {
  const { lang, tr } = useLang();
  const today = indiaDate();
  const [id] = useState(createUuid36);
  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState({
    name: "", dob: "", gender: "", birthWeight: "", verified: "",
    mother: "", guardian: "", phone: "", water: "", sanitation: "", fix: null,
    measuredDate: today, weight: "", height: "", muac: "", oedema: "",
    vaccineReview: "", illnessReview: "", vaccines: [], illnesses: [],
  });
  const [gps, setGps] = useState("idle");
  const gpsRequest = useRef(0);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const age = ageDaysFromDob(draft.dob, draft.measuredDate);
  const months = age / 30.4375;
  const isLength = age < LENGTH_TO_HEIGHT_AGE_DAYS;
  const lengthLabel = isLength ? tr("लेटाकर लंबाई (सेमी)", "Recumbent length (cm)") : tr("खड़े होकर ऊँचाई (सेमी)", "Standing height (cm)");
  const doses = eligibleDoses(draft.dob, draft.measuredDate);
  const voiceTarget = useRef(null);
  const [voiceMessage, setVoiceMessage] = useState("");
  const [voicedMeasurements, setVoicedMeasurements] = useState({});
  const speech = useFieldSpeech("hi", (transcript) => {
    const { field, bounds, label } = voiceTarget.current;
    const value = parseRegistrationVoice(field, transcript, bounds);
    if (value === null || ((field === "dob" || field === "measuredDate") && (value > today || (field === "measuredDate" && value < draft.dob)))) {
      setVoiceMessage(tr(`${label} समझ नहीं आया। फिर बोलें या टाइप करें।`, `Could not fill ${label}. Try again or enter it manually.`));
      return;
    }
    change(field, value, true);
    setVoiceMessage(tr(`${label} भर दिया गया। सहेजने से पहले जाँचें।`, `${label} filled. Review it before saving.`));
  }, () => setVoiceMessage(tr("माइक से आवाज़ नहीं मिली। दोबारा कोशिश करें या टाइप करें।",
    "Voice input is unavailable. Try again or enter it manually.")));
  const title = [tr("एमसीपी कार्ड और बच्चे की जानकारी", "MCP card and child identity"),
    tr("परिवार और घर का स्थान", "Caregiver, household and location"),
    tr("पहला माप और स्वास्थ्य इतिहास", "First measurement and health history")][step - 1];

  function change(key, value, voiced = false) {
    setDraft((current) => ({ ...current, [key]: value }));
    if (measurementVoiceFields.has(key)) setVoicedMeasurements((current) => ({ ...current, [key]: voiced }));
    setError("");
  }

  function mic(field, label, hint, bounds) {
    if (!speech.available) return null;
    const active = speech.listening && voiceTarget.current?.field === field;
    return <button type="button" className="secondary-btn min-h-11 px-3"
      aria-label={tr(`${label} हिंदी में बोलें। ${hint}`, `Dictate ${label} in Hindi. ${hint}`)}
      title={hint} disabled={speech.listening || saving} aria-pressed={active} onClick={() => {
        voiceTarget.current = { field, bounds, label };
        setVoiceMessage(tr(`बोलें · ${hint}`, `Say in Hindi · ${hint}`));
        speech.start();
      }}>
      <Mic size={18} aria-hidden="true" />
    </button>;
  }

  function yesNo(field, label, hint) {
    return <Field label={label} voice={mic(field, label, hint)}>
      <select className={fieldClass} required value={draft[field]} onChange={(e) => change(field, e.target.value)}>
        <option value="">{tr("चुनें", "Select")}</option>
        <option value="yes">{tr("हाँ", "Yes")}</option>
        <option value="no">{tr("नहीं", "No")}</option>
      </select>
    </Field>;
  }

  function toggle(field, value) {
    change(field, draft[field].includes(value) ? draft[field].filter((item) => item !== value) : [...draft[field], value]);
  }

  async function locate() {
    const request = ++gpsRequest.current;
    setGps("loading");
    const fix = await captureDoorstep();
    if (request !== gpsRequest.current) return;
    change("fix", fix);
    setGps(fix ? "available" : "unavailable");
  }

  async function advance(event) {
    event.preventDefault();
    if (submitting.current || speech.listening) return;
    if (step === 1 && !draft.name.trim()) {
      setError(tr("हिंदी या अंग्रेज़ी में बच्चे का नाम भरें।", "Enter the child's name in Hindi or English."));
      return;
    }
    if (step === 2 && !(draft.mother.trim() && draft.guardian.trim())) {
      setError(tr("माँ और पिता या अभिभावक का नाम भरें।", "Enter the mother’s name and the father or guardian’s name."));
      return;
    }
    if (step < 3) { setVoiceMessage(""); setStep(step + 1); return; }
    if (draft.dob > draft.measuredDate || age > 6 * 366) {
      setError(tr("जन्म तिथि और माप की तिथि जाँचें। यह फ़ॉर्म 0–6 वर्ष के बच्चों के लिए है।",
        "Check the date of birth and measurement date. This form is for children aged 0–6."));
      return;
    }
    const values = { weight_kg: Number(draft.weight), len_ht_cm: Number(draft.height),
      muac_cm: months >= 6 && draft.muac !== "" ? Number(draft.muac) : null };
    if (isLength && values.weight_kg > 25) {
      setError(tr("24 माह से छोटे बच्चे के लिए माप 25 किग्रा से अधिक है। फिर से जाँचें।",
        "Weight exceeds 25 kg for a child under 24 months. Recheck the reading."));
      return;
    }
    const validation = validateMeasurementPlausibility(values, null, months, lang);
    if (validation.errors.length) {
      setError(validation.errors.join(" "));
      return;
    }
    const vaccines = draft.vaccineReview === "RECORDED"
      ? doses.filter((dose) => draft.vaccines.includes(dose.dose_code)).map((dose) => dose.dose_code) : [];
    const illnesses = draft.illnessReview === "REPORTED" ? draft.illnesses : [];
    if ((draft.vaccineReview === "RECORDED" && !vaccines.length) || (draft.illnessReview === "REPORTED" && !illnesses.length)) {
      setError(tr("दर्ज टीका या बताई गई बीमारी चुनें।", "Select the completed vaccine or reported illness."));
      return;
    }
    submitting.current = true;
    setSaving(true);
    let childId;
    try {
      childId = await saveRegistration({
        draft: {
          ...draft, verified: draft.verified === "yes", oedema: draft.oedema === "yes", vaccines, illnesses,
          captureMode: Object.entries(voicedMeasurements).some(([field, used]) => used && (field !== "muac" || months >= 6))
            ? "VOICE" : "MANUAL",
        },
        registrationId: id, wardId: session.wardId, userId: session.userId,
      });
    } catch {
      setError(tr("इस डिवाइस पर पंजीकरण सहेजा नहीं जा सका। फिर कोशिश करें।",
        "Registration could not be saved on this device. Try again."));
      submitting.current = false;
      setSaving(false);
      return;
    }
    onSaved(childId);
  }

  return (
    <section className="mx-auto w-full max-w-3xl rounded-3xl border border-[#E4DCD2] bg-[#FAF8F5] p-5 md:p-8">
      <button type="button" className="secondary-btn mb-4" disabled={saving} onClick={onBack}>
        <ArrowLeft size={17} aria-hidden="true" /> {tr("वापस", "Back")}
      </button>
      <h1 className="page-title text-[#0F4C45]">{tr("नया बच्चा जोड़ें", "Add New Child")}</h1>
      <p className="muted">{(lang === "hi" ? ward?.name_hi : ward?.name) || session.wardId}</p>
      <p className="font-semibold text-[#0F4C45]">{tr(`चरण ${step} / 3`, `Step ${step} of 3`)} · {title}</p>
      <p className="muted" aria-live="polite">
        {voiceMessage || (speech.available
          ? tr("किसी फ़ील्ड के माइक पर टैप करके हिंदी में बोलें।", "Tap a field’s microphone to dictate in Hindi.")
          : tr("इस ब्राउज़र में बोलकर भरना उपलब्ध नहीं है। टाइप करके भरें।", "Hindi dictation is unavailable in this browser. You can type into the fields."))}
      </p>
      {speech.listening && <button type="button" className="secondary-btn min-h-11" onClick={() => {
        speech.cancel();
        setVoiceMessage("");
      }}>{tr("सुनना बंद करें", "Cancel dictation")}</button>}
      <form key={step} onSubmit={advance} className="mt-4 grid gap-4">
        {step === 1 && <>
          <p className="rounded-xl bg-[#E5EFEB] p-3">
            {tr("एमसीपी कार्ड या अस्पताल की छुट्टी पर्ची देखकर भरें। कोई आधार या फ़ोटो आवश्यक नहीं।",
              "Use the MCP card or hospital discharge slip. No Aadhaar or photo is required.")}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field label={tr("बच्चे का नाम", "Child name")} voice={mic("name", tr("बच्चे का नाम", "Child name"), "आरव शर्मा")}>
                <input className={fieldClass} required maxLength={120} value={draft.name} onChange={(e) => change("name", e.target.value)} />
              </Field>
              {draft.name.trim() && <p className="muted mt-1">{tr("हिंदी में", "Hindi spelling")} · <span lang="hi">{hindiName(draft.name)}</span></p>}
            </div>
            <Field label={tr("लिंग", "Sex")} voice={mic("gender", tr("लिंग", "Sex"), "लड़की / लड़का")}>
              <select className={fieldClass} required value={draft.gender} onChange={(e) => change("gender", e.target.value)}>
                <option value="">{tr("चुनें", "Select")}</option>
                <option value="F">{tr("बालिका", "Girl")}</option><option value="M">{tr("बालक", "Boy")}</option>
              </select>
            </Field>
            <Field label={tr("जन्म तिथि", "Date of birth")} voice={mic("dob", tr("जन्म तिथि", "Date of birth"), "12 जून 2025")}>
              <input className={fieldClass} type="date" required max={today} value={draft.dob} onChange={(e) => change("dob", e.target.value)} />
            </Field>
            <Field label={tr("जन्म का वजन (किग्रा)", "Birth weight (kg)")} voice={mic("birthWeight", tr("जन्म का वजन", "Birth weight"), "दो दशमलव छह किलो", [0.5, 6])}>
              <input className={fieldClass} type="number" required inputMode="decimal" min="0.5" max="6" step="0.1" value={draft.birthWeight} onChange={(e) => change("birthWeight", e.target.value)} />
            </Field>
          </div>
          {draft.dob && <p aria-live="polite">{tr(`आयु: ${Math.floor(months)} माह (${age} दिन)`, `Age: ${Math.floor(months)} months (${age} days)`)}</p>}
          {yesNo("verified", tr("एमसीपी कार्ड से जन्म विवरण जाँचा गया?", "Birth details checked against the MCP card?"), "हाँ / नहीं")}
        </>}
        {step === 2 && <>
          <p className="rounded-xl bg-[#E5EFEB] p-3 font-medium">{tr("नया परिवार जोड़ें", "Create a household")}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr("माँ का नाम", "Mother’s name")} voice={mic("mother", tr("माँ का नाम", "Mother’s name"), "सीता देवी")}>
              <input className={fieldClass} required maxLength={120} value={draft.mother} onChange={(e) => change("mother", e.target.value)} />
            </Field>
            <Field label={tr("पिता या अभिभावक का नाम", "Father or guardian’s name")} voice={mic("guardian", tr("अभिभावक का नाम", "Guardian’s name"), "नाम बोलें")}>
              <input className={fieldClass} required maxLength={120} value={draft.guardian} onChange={(e) => change("guardian", e.target.value)} />
            </Field>
            <Field label={tr("देखभालकर्ता का मोबाइल", "Caregiver mobile")} voice={mic("phone", tr("मोबाइल नंबर", "Mobile number"), "एक-एक अंक बोलें")}>
              <input className={fieldClass} type="tel" required inputMode="tel" autoComplete="tel" pattern="[+]?[0-9]{10,15}" maxLength={16} value={draft.phone} onChange={(e) => change("phone", e.target.value)} />
            </Field>
            {[["water", tr("पीने के पानी का स्रोत", "Drinking water source"), waterChoices, "हैंडपंप"],
              ["sanitation", tr("शौचालय की सुविधा", "Sanitation"), sanitationChoices, "घर का शौचालय"]].map(([key, label, choices, hint]) => (
              <Field key={key} label={label} voice={mic(key, label, hint)}>
                <select className={fieldClass} required value={draft[key]} onChange={(e) => change(key, e.target.value)}>
                  <option value="">{tr("चुनें", "Select")}</option>
                  {choices.map(([value, hi, en]) => <option key={value} value={value}>{tr(hi, en)}</option>)}
                </select>
              </Field>
            ))}
          </div>
          <button type="button" className={actionClass} disabled={gps === "loading"} onClick={locate}>
            <MapPin size={17} className="inline mr-2" aria-hidden="true" />
            {gps === "loading" ? tr("लोकेशन ले रहे हैं…", "Getting location…") : tr("घर की लोकेशन सेव करें", "Save home location")}
          </button>
          <p aria-live="polite" className="muted">{draft.fix
            ? tr(`लोकेशन मिली · ±${draft.fix.accuracy_m} मीटर`, `Location captured · ±${draft.fix.accuracy_m} m`)
            : gps === "unavailable"
              ? tr("लोकेशन उपलब्ध नहीं। अभी आगे बढ़ें, बाद में जोड़ सकते हैं।", "Location unavailable. Continue now and add it later.")
              : tr("लोकेशन वैकल्पिक है।", "Location is optional.")}</p>
        </>}
        {step === 3 && <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr("माप की तिथि", "Measurement date")} voice={mic("measuredDate", tr("माप की तिथि", "Measurement date"), "12 जून 2025")}>
              <input className={fieldClass} type="date" required min={draft.dob} max={today} value={draft.measuredDate} onChange={(e) => change("measuredDate", e.target.value)} />
            </Field>
            <Field label={tr("वजन (किग्रा)", "Weight (kg)")} voice={mic("weight", tr("वजन", "Weight"), "सात दशमलव चार किलो", [1, isLength ? 25 : 35])}>
              <input className={fieldClass} required type="number" inputMode="decimal" min="1" max={isLength ? "25" : "35"} step="0.1" value={draft.weight} onChange={(e) => change("weight", e.target.value)} />
            </Field>
            <Field label={lengthLabel} voice={mic("height", lengthLabel, "इकहत्तर सेंटीमीटर", [40, 130])}>
              <input className={fieldClass} required type="number" inputMode="decimal" min="40" max="130" step="0.1" value={draft.height} onChange={(e) => change("height", e.target.value)} />
            </Field>
            {months >= 6 && <Field label={tr("बांह की गोलाई (MUAC, सेमी)", "Upper-arm circumference (MUAC, cm)")} voice={mic("muac", "MUAC", "बारह दशमलव पाँच", [7, 25])}>
              <input className={fieldClass} type="number" required inputMode="decimal" min="7" max="25" step="0.1" value={draft.muac} onChange={(e) => change("muac", e.target.value)} />
            </Field>}
          </div>
          <details className="rounded-xl border border-[#DDD6CD] p-3">
            <summary className="cursor-pointer font-semibold">{tr("? कैसे मापें", "? How to measure")}</summary>
            <p className="mt-2">{isLength
              ? tr("लंबाई बोर्ड पर बच्चे को पीठ के बल लिटाएँ। सिर स्थिर रखें और पैर सीधे करके एड़ियाँ फुटबोर्ड से लगाएँ।",
                "Use a length board with the child lying flat. Keep the head against the fixed board and straighten the legs to bring the heels to the footboard.")
              : tr("बिना जूते बच्चे को सीधे खड़ा करें और सिर पर हेडपीस समतल रखें।",
                "Remove shoes. Have the child stand upright and lower the headpiece flat onto the head.")}</p>
          </details>
          {yesNo("oedema", tr("दोनों पैरों में दबाने पर गड्ढा छोड़ने वाली सूजन?", "Bilateral pitting oedema?"), "हाँ / नहीं")}
          <Field label={tr("टीकाकरण रिकॉर्ड", "Vaccination record")} voice={mic("vaccineReview", tr("टीकाकरण रिकॉर्ड", "Vaccination record"), "टीके दर्ज हैं / कोई टीका दर्ज नहीं")}>
            <select className={fieldClass} required value={draft.vaccineReview} onChange={(e) => change("vaccineReview", e.target.value)}>
              <option value="">{tr("चुनें", "Select")}</option>
              <option value="RECORDED">{tr("टीके दर्ज हैं", "Completed doses recorded")}</option>
              <option value="NONE">{tr("कोई टीका दर्ज नहीं", "No doses recorded")}</option>
            </select>
          </Field>
          {draft.vaccineReview === "RECORDED" && <fieldset className="rounded-xl border border-[#DDD6CD] p-3">
            <legend className="font-semibold px-1">{tr("एमसीपी कार्ड पर दर्ज टीके", "Completed vaccines on the MCP card")}</legend>
            <div className="grid gap-x-4 sm:grid-cols-2">{doses.map((dose) => (
              <label key={dose.dose_code} className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={draft.vaccines.includes(dose.dose_code)} onChange={() => toggle("vaccines", dose.dose_code)} />
                {tr(dose.name_hi || dose.vaccine_name, dose.vaccine_name)}
              </label>
            ))}</div>
          </fieldset>}
          <Field label={tr("पिछले 14 दिनों में बीमारी हुई?", "Illness in the last 14 days?")} voice={mic("illnessReview", tr("हाल की बीमारी", "Recent illness"), "हाँ / नहीं")}>
            <select className={fieldClass} required value={draft.illnessReview} onChange={(e) => change("illnessReview", e.target.value)}>
              <option value="">{tr("चुनें", "Select")}</option>
              <option value="REPORTED">{tr("हाँ, बीमारी बताई गई", "Yes, illness reported")}</option>
              <option value="NONE">{tr("कोई बीमारी नहीं बताई गई", "No illness reported")}</option>
            </select>
          </Field>
          {draft.illnessReview === "REPORTED" && <fieldset>
            <legend className="font-semibold mb-2">{tr("पिछले 14 दिनों में बीमारी", "Illness in the last 14 days")}</legend>
            <div className="flex flex-wrap gap-2">{ILLNESS_CHOICES.map(([code, hi, en]) => (
              <button key={code} type="button" aria-pressed={draft.illnesses.includes(code)} onClick={() => toggle("illnesses", code)}
                className={draft.illnesses.includes(code) ? actionClass : "secondary-btn min-h-11"}>{tr(hi, en)}</button>
            ))}</div>
          </fieldset>}
        </>}
        {error && <p role="alert" className="text-red-800">{error}</p>}
        <div className="flex flex-wrap justify-between gap-2">
          {step > 1 && <button type="button" className="secondary-btn" disabled={saving || speech.listening} onClick={() => { setError(""); setVoiceMessage(""); setStep(step - 1); }}>
            {tr("पिछला चरण", "Previous step")}
          </button>}
          <button type="submit" className={actionClass} disabled={saving || speech.listening}>
            {step < 3 ? tr("आगे बढ़ें", "Continue") : saving ? tr("सहेज रहे हैं…", "Saving…") : tr("पंजीकरण सहेजें", "Save registration")}
          </button>
        </div>
      </form>
    </section>
  );
}
