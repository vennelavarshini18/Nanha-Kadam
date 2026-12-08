import { useState } from "react";
import { db, buildSyncMeta } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { buildWeightCheckSamples } from "../lib/vhsndWeightCheck.js";

export async function saveWeightCheck(session, assessment, repeats = null) {
  return db.transaction("rw", db.vhsnd_weight_checks, db.sync_queue, async () => {
    const existing = await db.vhsnd_weight_checks.get(session.session_id);
    if (existing?.completed_by || (existing && !repeats)) return;
    const samples = existing?.samples ?? buildWeightCheckSamples(assessment);
    const row = {
      session_id: session.session_id,
      ward_id: session.ward_id,
      eligible_count: existing?.eligible_count ?? assessment.eligible_count,
      shifted_count: existing?.shifted_count ?? assessment.shifted_count,
      direction: existing?.direction ?? assessment.direction,
      completed_by: repeats?.userId ?? null,
      samples: samples.map((sample) => ({
        ...sample,
        repeat_kg: repeats ? Number(repeats.values[sample.meas_id]) : null,
      })),
      ...buildSyncMeta({ client_uuid: existing?.client_uuid, version: (existing?.version ?? 0) + 1 }),
    };
    await db.vhsnd_weight_checks.put(row);
    // Both states carry full evidence. An offline completion can replace its pending draft.
    await db.sync_queue.put({
      queue_id: `weight_check_${row.client_uuid}`,
      table: "vhsnd_weight_checks",
      record_id: row.session_id,
      operation: "UPSERT",
      status: "PENDING",
      created_at: row.updated_at,
      client_uuid: row.client_uuid,
      updated_at: row.updated_at,
      version: row.version,
      payload: row,
    });
  });
}

export function WeightCheckEvidence({ check }) {
  const { tr } = useLang();
  return (
    <table className="w-full text-sm text-left">
      <thead>
        <tr>
          <th scope="col">{tr("माप", "Reading")}</th>
          <th scope="col">{tr("अनुमानित किग्रा", "Expected kg")}</th>
          <th scope="col">{tr("मूल किग्रा", "Original kg")}</th>
          <th scope="col">{tr("दोबारा किग्रा", "Repeat kg")}</th>
        </tr>
      </thead>
      <tbody>
        {check.samples.map((sample, index) => (
          <tr key={sample.meas_id}>
            <th scope="row">{index + 1}</th>
            <td>{sample.expected_kg}</td>
            <td>{sample.original_kg}</td>
            <td>{sample.repeat_kg ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function VhsndWeightCheck({ session, assessment, check, measurements, children, userId, onRefresh }) {
  const { tr, pickName } = useLang();
  const [values, setValues] = useState({});
  const [equipmentChecked, setEquipmentChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const evidence = check ?? assessment;
  if (!evidence || (!check && assessment.state !== "SHIFT")) return null;

  const canComplete = equipmentChecked && userId && check?.samples.every((sample) => {
    const weight = Number(values[sample.meas_id]);
    return weight >= 1 && weight <= 35;
  });

  async function handleSave(event, complete) {
    event.preventDefault();
    if (saving || (complete && !canComplete)) return;
    setSaving(true);
    setError(false);
    try {
      await saveWeightCheck(session, assessment, complete ? { values, userId } : null);
      await onRefresh?.();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby={`check-${session.session_id}`}>
      <h2 id={`check-${session.session_id}`}>
        {check?.completed_by ? tr("दोबारा माप दर्ज हैं", "Repeat readings recorded") : tr("वजन सत्र की जाँच करें", "Verify this weighing session")}
      </h2>
      <p>{session.session_date} · {tr("तराजू", "Scale")} {session.scale_label}</p>
      <p>
        {evidence.direction === "LOWER"
          ? tr(`${evidence.eligible_count} में से ${evidence.shifted_count} वजन अनुमान से कम हैं।`, `${evidence.shifted_count} of ${evidence.eligible_count} comparable weights were lower than expected.`)
          : tr(`${evidence.eligible_count} में से ${evidence.shifted_count} वजन अनुमान से अधिक हैं।`, `${evidence.shifted_count} of ${evidence.eligible_count} comparable weights were higher than expected.`)}
      </p>
      {check?.completed_by ? <WeightCheckEvidence check={check} /> : check ? (
        <form className="stack" onSubmit={(event) => handleSave(event, true)}>
          <p>{tr("तराजू की जाँच करें, फिर चुने गए बच्चों का वजन दोबारा लें।", "Check the scale, then weigh the selected children again.")}</p>
          <label>
            <input type="checkbox" checked={equipmentChecked} onChange={(event) => setEquipmentChecked(event.target.checked)} />
            {" "}{tr("मैंने तराजू की जाँच की है", "I checked the scale")}
          </label>
          {check.samples.map((sample, index) => {
            const reading = measurements.find((row) => row.meas_id === sample.meas_id);
            const child = children.find((row) => row.child_id === (reading?.child_id ?? sample.child_id));
            return (
              <label className="stack" key={sample.meas_id}>
                <span>{child ? pickName(child) : tr(`माप ${index + 1}`, `Reading ${index + 1}`)} · {tr("दोबारा वजन (किग्रा)", "Repeat weight (kg)")}</span>
                <input type="number" inputMode="decimal" min="1" max="35" step="0.1" required
                  value={values[sample.meas_id] ?? ""}
                  onChange={(event) => setValues((prior) => ({ ...prior, [sample.meas_id]: event.target.value }))} />
              </label>
            );
          })}
          <button type="submit" className="primary-btn" disabled={!canComplete || saving}>
            {tr("दोबारा माप सहेजें", "Save repeat readings")}
          </button>
        </form>
      ) : (
        <button type="button" className="secondary-btn" disabled={saving} onClick={(event) => handleSave(event, false)}>
          {tr("जाँच शुरू करें", "Start verification")}
        </button>
      )}
      {error && <p role="alert">{tr("जाँच सहेजी नहीं गई। फिर कोशिश करें।", "Could not save verification. Try again.")}</p>}
    </section>
  );
}
