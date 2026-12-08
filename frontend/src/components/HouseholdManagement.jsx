import { useState } from "react";
import { MapPin } from "lucide-react";
import { indiaDate } from "../lib/calendarDate.js";
import { useLang } from "../lib/i18n.js";
import { captureDoorstep, LOCATION_REASONS, saveHouseholdLocation, saveMigration } from "../lib/registration.js";

export default function HouseholdManagement({ child, household, session, readOnly, onRefresh }) {
  const { tr } = useLang();
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fix, setFix] = useState(null);
  const [reason, setReason] = useState("");
  const [day, setDay] = useState(indiaDate);
  const migrated = child.status === "MIGRATED_OUT";
  const householdName = household?.head_name_hi || household?.head_name;

  function edit(next) {
    setEditing(editing === next ? null : next);
    setReason("");
    setMessage("");
    setFix(null);
  }

  async function locate() {
    setBusy(true);
    setMessage("");
    try {
      const point = await captureDoorstep();
      setFix(point);
      if (!point) setMessage(tr("लोकेशन उपलब्ध नहीं। बाद में फिर कोशिश करें।", "Location unavailable. Try again later."));
    } finally { setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    if (busy || readOnly || !reason.trim() || (editing === "location" && !fix)) return;
    setBusy(true);
    try {
      if (editing === "location") await saveHouseholdLocation({ household, fix, reason, session });
      else await saveMigration({ child, day, reason });
      setEditing(null);
      setMessage(tr("इस डिवाइस पर सहेजा गया।", "Saved on this device."));
      await onRefresh?.();
    } catch {
      setMessage(tr("बदलाव पूरा नहीं हुआ। सिंक स्थिति जाँचें या फिर कोशिश करें।",
        "The update could not finish. Check Sync Status or try again."));
    } finally { setBusy(false); }
  }

  const field = "w-full rounded-xl border border-[#DDD6CD] bg-white p-3 min-h-11";
  return <section className="card stack bg-[#FAF8F5]" aria-label={tr("परिवार और पंजीकरण", "Household and enrollment")}>
    <h2 className="text-[#0F4C45]">{tr("परिवार और पंजीकरण", "Household and enrollment")}</h2>
    {householdName && <p>{householdName}</p>}
    {child.mother_name && <p>{tr("माँ", "Mother")} · {child.mother_name}</p>}
    {child.father_or_guardian_name && <p>{tr("अभिभावक", "Guardian")} · {child.father_or_guardian_name}</p>}
    {child.caregiver_phone && <p>{tr("देखभालकर्ता का मोबाइल", "Caregiver mobile")} · {child.caregiver_phone}</p>}
    {child.mcp_card_verified && <p>{tr("जन्म विवरण एमसीपी कार्ड से जाँचा गया", "Birth details checked against the MCP card")}</p>}
    <p>{household?.lat != null && household?.lng != null
      ? tr("घर का स्थान सहेजा गया है", "Home location saved") + (household.geo_accuracy_m != null ? ` · ±${household.geo_accuracy_m} m` : "")
      : tr("घर का स्थान अभी उपलब्ध नहीं है", "Home location unavailable")}</p>
    {migrated && <p className="font-semibold">{tr("गाँव से बाहर चले गए", "Migrated out")} · {child.migrated_on} · {child.migration_reason}</p>}
    {session && !readOnly && <div className="flex flex-wrap gap-2">
      {household && <button type="button" disabled={busy} className="secondary-btn min-h-11" onClick={() => edit("location")}>
        <MapPin size={16} aria-hidden="true" /> {tr("घर की लोकेशन बदलें", "Update home location")}
      </button>}
      {!migrated && <button type="button" disabled={busy} className="secondary-btn min-h-11" onClick={() => edit("migration")}>
        {tr("गाँव से बाहर चले गए", "Mark migrated out")}
      </button>}
    </div>}
    {editing && !readOnly && <form className="grid gap-3" onSubmit={save}>
      {editing === "location" ? <>
        <label className="grid gap-1">{tr("लोकेशन बदलने का कारण", "Reason for changing location")}
          <select className={field} value={reason} required onChange={(e) => setReason(e.target.value)}>
            <option value="">{tr("कारण चुनें", "Select a reason")}</option>
            {LOCATION_REASONS.map(([code, hi, en]) => <option key={code} value={code}>{tr(hi, en)}</option>)}
          </select>
        </label>
        <button type="button" className="secondary-btn" disabled={busy} onClick={locate}>
          {tr("नई लोकेशन लें", "Capture new location")}{fix ? ` · ±${fix.accuracy_m} m` : ""}
        </button>
      </> : <>
        <label className="grid gap-1">{tr("गाँव छोड़ने की तिथि", "Date the child moved out")}
          <input className={field} type="date" value={day} required min={child.dob} max={indiaDate()} onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="grid gap-1">{tr("स्थानांतरण का कारण", "Reason for migration")}
          <textarea className={field} required maxLength={240} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <p className="muted">{tr("इतिहास सुरक्षित रहेगा। बच्चा सक्रिय सूची से हट जाएगा।", "The child's history is kept. The child will leave the active roster.")}</p>
      </>}
      <button type="submit" className="primary-btn" disabled={busy || (editing === "location" && !fix)}>
        {editing === "location" ? tr("नई लोकेशन सहेजें", "Save new location") : tr("स्थानांतरण पक्का करें", "Confirm migration")}
      </button>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
