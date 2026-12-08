import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { LOCATION_REASONS } from "../lib/registration.js";

export default function HouseholdLocationAudit({ wardId, onSelectChild, detailsMap }) {
  const { lang, tr, pickName } = useLang();
  const events = useLiveQuery(async () =>
    (await db.household_location_updates.where("ward_id").equals(wardId).toArray())
      .filter((row) => !row.deleted_at)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 25), [wardId], []);
  const visits = useLiveQuery(async () =>
    (await db.visits.where("ward_id").equals(wardId).toArray())
      .filter((row) => !row.deleted_at && (row.gps_status === "OUT_OF_RANGE" || row.dist_bucket === ">450m"))
      .sort((a, b) => String(b.actual || b.planned).localeCompare(String(a.actual || a.planned))).slice(0, 25), [wardId], []);
  const formatter = new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-IN",
    { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const point = (lat, lon) => lat == null || lon == null ? tr("कोई पिन नहीं", "No pin") : `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
  return <section className="card stack" aria-label={tr("घर की लोकेशन की समीक्षा", "Household location audit")}>
    <h3>{tr("घर की लोकेशन की समीक्षा", "Household location audit")} · {wardId.replace("ward_", tr("वार्ड ", "Ward "))}</h3>
    <h4>{tr("हाल में बदले गए पिन", "Recent household pin changes")}</h4>
    {!events.length && <p className="muted">{tr("इस वार्ड में कोई पिन बदलाव सिंक नहीं हुआ है।", "No pin changes have synced for this ward.")}</p>}
    {events.map((event) => {
      const reason = LOCATION_REASONS.find(([code]) => code === event.reason);
      return <article key={event.event_id} className="rounded-xl border border-[#DDD6CD] p-3">
        <strong>{event.household_id}</strong> · {reason ? tr(reason[1], reason[2]) : event.reason}
        <p>{point(event.old_lat, event.old_lon)} → {point(event.new_lat, event.new_lon)} · ±{event.accuracy_m} m</p>
        <p className="muted">{formatter.format(new Date(event.updated_at))} · {event.actor_id}</p>
      </article>;
    })}
    <h4>{tr("घर की सीमा से बाहर दर्ज भेंटें", "Out-of-range visits")}</h4>
    {!visits.length && <p className="muted">{tr("इस वार्ड में कोई ऐसी भेंट नहीं है।", "No out-of-range visits in this ward.")}</p>}
    {visits.map((visit) => <article key={visit.visit_id} className="rounded-xl border border-[#DDD6CD] p-3">
      {detailsMap[visit.child_id] ? (
        <button className="text-link-btn" type="button" onClick={() => onSelectChild(visit.child_id)}>
          {pickName(detailsMap[visit.child_id].child)}
        </button>
      ) : visit.child_id}
      <p className="muted">{visit.actual || visit.planned} · {visit.user_id} {visit.accuracy_m != null && `· ±${visit.accuracy_m} m`}</p>
    </article>)}
  </section>;
}
