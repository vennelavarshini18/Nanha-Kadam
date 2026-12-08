const DAY_MS = 86_400_000;
const MIN_COMPARABLE = 5;
const MIN_SHIFTED = 3;
const MIN_SHARE = 0.6;

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
}

function day(value) {
  return Date.parse(String(value ?? "").slice(0, 10)) / DAY_MS;
}

function expectedWeight(history, sessionDay) {
  const byDay = new Map();
  for (const row of history) {
    const date = day(row.date);
    const age = sessionDay - date;
    const weight = Number(row.weight_kg);
    if (!(age > 0 && age <= 120 && weight >= 1 && weight <= 35) || row.dq_flagged) continue;
    const previous = byDay.get(date);
    if (!previous || String(row.measured_at) > String(previous.measured_at)) byDay.set(date, row);
  }
  const points = [...byDay].sort(([a], [b]) => a - b).slice(-6)
    .map(([date, row]) => ({ elapsed: date - sessionDay, weight: Number(row.weight_kg) }));
  const last = points.at(-1);
  if (points.length < 3 || last.elapsed < -60 || last.elapsed - points[0].elapsed < 21) return null;

  // Median pairwise slopes resist a single historical outlier; the prediction is for this date.
  const slopes = points.flatMap((a, i) => points.slice(i + 1)
    .map((b) => (b.weight - a.weight) / (b.elapsed - a.elapsed)));
  const slope = median(slopes);
  const expected = median(points.map((p) => p.weight - slope * p.elapsed));
  if (expected < 1 || expected > 35) return null;
  const scatter = median(points.map((p) => Math.abs(p.weight - expected - slope * p.elapsed)));
  return { expected, margin: Math.max(0.3, expected * 0.035, 3 * scatter) };
}

/** Session data-quality evidence only. This never writes a measurement or evaluates clinical risk. */
export function assessWeighingSession(session, measurements) {
  if (!session?.scale_label || session.mode !== "LIVE") return null;
  const sessionDay = day(session.session_date);
  const history = new Map();
  const originals = new Map();
  for (const row of measurements) {
    if (row.deleted_at || row.is_practice || row.ward_id !== session.ward_id) continue;
    if (row.session_id === session.session_id) {
      const first = originals.get(row.child_id);
      if (!first || String(row.measured_at) < String(first.measured_at)) originals.set(row.child_id, row);
    } else {
      if (!history.has(row.child_id)) history.set(row.child_id, []);
      history.get(row.child_id).push(row);
    }
  }

  const comparable = [];
  for (const [childId, original] of originals) {
    const baseline = expectedWeight(history.get(childId) ?? [], sessionDay);
    const weight = Number(original.weight_kg);
    if (!baseline || !(weight >= 1 && weight <= 35)) continue;
    const delta = weight - baseline.expected;
    comparable.push({
      meas_id: original.meas_id,
      child_id: childId,
      original_kg: weight,
      expected_kg: Number(baseline.expected.toFixed(2)),
      score: delta / baseline.margin,
    });
  }
  if (comparable.length < MIN_COMPARABLE) {
    return { state: "INSUFFICIENT", eligible_count: comparable.length };
  }

  const lower = comparable.filter((row) => row.score < -1).sort((a, b) => a.score - b.score);
  const upper = comparable.filter((row) => row.score > 1).sort((a, b) => b.score - a.score);
  const shifted = lower.length >= upper.length ? lower : upper;
  if (shifted.length < MIN_SHIFTED || shifted.length / comparable.length < MIN_SHARE) {
    return { state: "NO_SHIFT", eligible_count: comparable.length };
  }
  const flagged = shifted.slice(0, 2);
  const remaining = comparable.filter((row) => !flagged.includes(row));
  return {
    state: "SHIFT",
    eligible_count: comparable.length,
    shifted_count: shifted.length,
    direction: shifted === lower ? "LOWER" : "UPPER",
    flagged,
    remaining,
  };
}

export function buildWeightCheckSamples(assessment, random = Math.random) {
  const control = assessment.remaining[Math.floor(random() * assessment.remaining.length)];
  // Preserve no indication in the entry form of which sample was selected as a control.
  return [...assessment.flagged, control].sort((a, b) => a.meas_id.localeCompare(b.meas_id))
    .map(({ meas_id, child_id, expected_kg, original_kg }) => ({ meas_id, child_id, expected_kg, original_kg, repeat_kg: null }));
}
