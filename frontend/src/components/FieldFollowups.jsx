import { useEffect, useState } from "react";
import { useLang } from "../lib/i18n.js";
import { askFieldAssistant, saveFollowupEvent, useFieldSpeech, useFollowups } from "../lib/fieldAssist.js";
import { createSpeechToggleController } from "../lib/speechToggle.js";
import { buildVisitBriefing } from "../lib/visitBriefing.js";

export function NextVisit({ child, visits = [], measurements = [], risk, actions = [], session, onRefresh }) {
  const { lang, tr } = useLang();
  const { items, conflicts } = useFollowups(child.child_id);
  const [expanded, setExpanded] = useState(false);
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [activeBriefing, setActiveBriefing] = useState(null);
  const [audioMessage, setAudioMessage] = useState("");
  const [audio] = useState(() => createSpeechToggleController({ onStateChange: setActiveBriefing }));
  const briefing = buildVisitBriefing(child, measurements, risk, items, { lang, visits, actions });
  const speech = useFieldSpeech(lang, (text) => {
    setNote(text);
    setDraft(null);
  }, () => setMessage(tr("आवाज़ दर्ज नहीं हुई। लिखकर जारी रखें।", "Voice capture failed. Continue by typing.")));

  useEffect(() => {
    if (expanded) window.speechSynthesis?.getVoices();
  }, [expanded]);

  useEffect(() => () => {
    if (audio.getActiveId() !== null) audio.stop();
  }, [audio, briefing.speechText, lang]);

  function toggleBriefing() {
    if (audio.getActiveId() !== null) {
      audio.stop();
      return;
    }
    const locale = `${lang}-in`;
    const voices = window.speechSynthesis.getVoices().filter((voice) => voice.localService);
    const voice = voices.find((candidate) => candidate.lang.toLowerCase() === locale)
      || voices.find((candidate) => candidate.lang.toLowerCase().split("-")[0] === lang);
    if (!voice) {
      setAudioMessage(tr("इस डिवाइस पर ऑफ़लाइन हिंदी आवाज़ उपलब्ध नहीं है। ऊपर जानकारी पढ़ें।",
        "An offline English voice is unavailable on this device. You can read the briefing above."));
      return;
    }
    setAudioMessage("");
    audio.toggle("visit-briefing", briefing.speechText, { lang: voice.lang, rate: 0.92, voice });
  }

  async function buildDraft() {
    setBusy(true);
    setMessage("");
    let suggestion;
    try {
      if (navigator.onLine) {
        const { suggestion: result } = await askFieldAssistant("visit-draft", {
          transcript: note.trim(), asof: new Date().toISOString().slice(0, 10),
        }, session);
        suggestion = result;
      }
    } catch {
      // The same review form supports a worker-entered draft.
    } finally {
      setDraft(suggestion
        ? { ...suggestion, generated: true }
        : { observation: note.trim(), task: "", due: "", generated: false });
      if (!suggestion) setMessage(tr("काम और तारीख भरें।", "Enter the follow-up and due date."));
      setBusy(false);
    }
  }

  async function saveDraft() {
    setBusy(true);
    try {
      await saveFollowupEvent({
        child, stage: "REPORTED", session, note: draft.observation, task: draft.task, due: draft.due,
      });
      setNote("");
      setDraft(null);
      setMessage(tr("फॉलो-अप दर्ज हुआ।", "Follow-up recorded."));
      await onRefresh?.();
    } catch {
      setMessage(tr("फॉलो-अप दर्ज नहीं हुआ। फिर कोशिश करें।", "Could not record the follow-up. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" style={{ background: "#FAF8F5" }}>
      <button type="button" className="secondary-btn" aria-expanded={expanded} onClick={() => {
        if (expanded && audio.getActiveId() !== null) audio.stop();
        setAudioMessage("");
        setExpanded(!expanded);
      }}>
        {tr("अगली गृह भेंट", "The Next Visit")}
      </button>
      {expanded && <>
        <p>{briefing.displayText || tr("अभी कोई पिछली जानकारी उपलब्ध नहीं है।", "No previous visit or measurement is available yet.")}</p>
        {briefing.sources.length > 0 && (
          <ul className="pill-row m-0 list-none p-0" aria-label={tr("जानकारी के स्रोत", "Briefing sources")}>
            {briefing.sources.map(({ id, label }) => <li key={id} className="info-pill visit-briefing-source">{label}</li>)}
          </ul>
        )}
        {briefing.speechText && globalThis.speechSynthesis && globalThis.SpeechSynthesisUtterance && (
          <button type="button" className="text-link-btn visit-briefing-listen"
            aria-pressed={Boolean(activeBriefing)} onClick={toggleBriefing}>
            {activeBriefing ? tr("आवाज़ रोकें", "Stop audio") : tr("भेंट की जानकारी सुनें", "Listen to visit briefing")}
          </button>
        )}
        {audioMessage && <p className="muted" role="status">{audioMessage}</p>}
        <label className="field">
          {tr("भेंट का नोट", "Visit note")}
          <textarea className="plain-input" maxLength={500} value={note} disabled={busy || speech.listening}
            placeholder={tr("काम का विवरण दें। नाम या फ़ोन नंबर छोड़ दें।", "Describe the visit without names or phone numbers.")}
            onChange={(event) => { setNote(event.target.value); setDraft(null); }} />
        </label>
        <div className="pill-row">
          {speech.available && <button type="button" className="secondary-btn" onClick={speech.start} disabled={busy || speech.listening}>
            {speech.listening ? tr("सुन रहे हैं…", "Listening…") : tr("बोलें", "Speak note")}
          </button>}
          <button type="button" className="primary-btn visit-briefing-draft" disabled={busy || speech.listening || !note.trim()} onClick={buildDraft}>
            {busy ? tr("कृपया प्रतीक्षा करें…", "Please wait…") : tr("फॉलो-अप का मसौदा बनाएँ", "Draft follow-up")}
          </button>
        </div>
        {draft && (
          <form className="stack" onSubmit={(event) => { event.preventDefault(); saveDraft(); }}>
            <strong>{draft.generated ? tr("AI मसौदा · सहेजने से पहले जाँचें", "AI draft · Review before saving")
              : tr("फॉलो-अप विवरण", "Follow-up details")}</strong>
            <label className="field">{tr("अवलोकन", "Observation")}
              <textarea required maxLength={500} value={draft.observation} onChange={(e) => setDraft({ ...draft, observation: e.target.value })} />
            </label>
            <label className="field">{tr("अगला काम", "Follow-up task")}
              <input required maxLength={240} value={draft.task} onChange={(e) => setDraft({ ...draft, task: e.target.value })} />
            </label>
            <label className="field">{tr("नियत तारीख", "Due date")}
              <input required type="date" value={draft.due || ""} onChange={(e) => setDraft({ ...draft, due: e.target.value })} />
            </label>
            <button className="primary-btn" disabled={busy || !draft.observation.trim() || !draft.task.trim()}>
              {tr("जाँचकर फॉलो-अप दर्ज करें", "Confirm and record follow-up")}
            </button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
        <FollowupList items={items} conflicts={conflicts} session={session} onRefresh={onRefresh} />
      </>}
    </section>
  );
}

function FollowupCard({ item, session, onRefresh, childName, readOnly }) {
  const { tr } = useLang();
  const report = item.REPORTED;
  const assignment = item.ASSIGNED;
  const confirmation = item.CONFIRMED;
  const reminder = item.REMINDED;
  const task = assignment || report;
  const supervisor = session?.scope === "MUKHYA_SEVIKA";
  const [owner, setOwner] = useState("AWW");
  const [note, setNote] = useState("");
  const [due, setDue] = useState(task.due);
  const [investigation, setInvestigation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const overdue = !confirmation && task.due < new Date().toISOString().slice(0, 10);

  async function investigate() {
    setBusy(true);
    try {
      const result = await askFieldAssistant(`followups/${report.followup_id}/investigate`, {}, session);
      setInvestigation(result);
      if (result.suggestion) {
        setOwner(result.suggestion.owner);
        setNote(result.suggestion.draft);
      }
      setMessage(result.suggestion ? "" : tr("सुझाव उपलब्ध नहीं है।", "AI suggestion unavailable. Review the evidence and assign manually."));
    } catch {
      setMessage(tr("जाँच उपलब्ध नहीं है।", "Investigation unavailable. You can assign manually."));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    try {
      await saveFollowupEvent({
        child: task, followupId: task.followup_id, session, note,
        stage: supervisor ? "ASSIGNED" : "CONFIRMED",
        task: supervisor ? report.task : null, due: supervisor ? due : null, owner: supervisor ? owner : null,
      });
      setNote("");
      await onRefresh?.();
    } catch {
      setMessage(tr("सहेज नहीं पाए। फिर कोशिश करें।", "Could not save. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="action-box stack">
      {childName && <strong>{childName} · {task.ward_id.replace("ward_", tr("वार्ड ", "Ward "))}</strong>}
      <strong>{task.task}</strong>
      {report && <p>{report.note}</p>}
      <p className="muted">
        {confirmation ? tr("परिवार से पुष्टि हुई", "Confirmed with family")
          : assignment ? tr("काम सौंपा गया", "Assigned") : tr("सौंपना बाकी", "Awaiting assignment")}
        {" · "}{task.due}{overdue ? tr(" · समय सीमा बीती", " · Overdue") : ""}
        {[report, assignment, reminder, confirmation].some((step) => step?.pending) ? tr(" · सिंक बाकी", " · Pending sync") : ""}
      </p>
      {assignment && <p>{assignment.owner === "AWW" ? tr("आंगनवाड़ी कार्यकर्ता", "AWW") : tr("मुख्य सेविका", "Supervisor")} · {assignment.note}</p>}
      {reminder && <p>{tr("मुख्य सेविका का अनुस्मारक", "Supervisor reminder")} · {reminder.note}</p>}
      {confirmation && <p>{confirmation.note}</p>}
      {supervisor && !assignment && !readOnly && (
        <button type="button" className="secondary-btn" onClick={investigate} disabled={busy || report.pending}>
          {busy ? tr("जाँच रहे हैं…", "Checking…") : tr("AI से जाँचें", "Investigate with AI")}
        </button>
      )}
      {investigation && !assignment && (
        <div>
          <strong>{{
            THR: tr("राशन रिकॉर्ड", "Ration records"),
            REFERRAL: tr("रेफरल रिकॉर्ड", "Referral records"),
            OPEN_TASKS: tr("बाकी फॉलो-अप", "Follow-up backlog"),
          }[investigation.tool]}</strong>
          <dl>
            {Object.entries(investigation.evidence).map(([key, value]) => (
              <div key={key}><dt>{{
                period: tr("माह", "Period"),
                recorded_stockouts: tr("दर्ज राशन की कमी", "Recorded stockouts"),
                open_followups: tr("बाकी फॉलो-अप", "Open follow-ups"),
              }[key] || key}</dt><dd>{value ?? "—"}</dd></div>
            ))}
          </dl>
        </div>
      )}
      {!readOnly && (supervisor ? !assignment && !report.pending : assignment && !confirmation) && (
        <form className="stack" onSubmit={submit}>
          {supervisor && <>
            <label className="field">{tr("ज़िम्मेदारी", "Assign to")}
              <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="AWW">{tr("आंगनवाड़ी कार्यकर्ता", "AWW")}</option>
                <option value="SUPERVISOR">{tr("मुख्य सेविका", "Supervisor")}</option>
              </select>
            </label>
            <label className="field">{tr("नियत तारीख", "Due date")}
              <input required type="date" value={due} onChange={(e) => setDue(e.target.value)} />
            </label>
          </>}
          <label className="field">{supervisor ? tr("काम का संदेश", "Assignment note") : tr("परिवार को क्या मिला?", "What reached the family?")}
            <textarea required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="primary-btn" disabled={busy || !note.trim()}>
            {supervisor ? tr("जाँचकर काम सौंपें", "Approve assignment") : tr("परिवार से पुष्टि दर्ज करें", "Confirm with family")}
          </button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </article>
  );
}

function FollowupList({ items, conflicts, session, onRefresh, names, readOnly }) {
  const { tr } = useLang();
  return <>
    {conflicts.some((event) => event.actor_id === session?.userId) && (
      <p role="alert">{tr("एक बदलाव स्वीकार नहीं हुआ। मौजूदा स्थिति देखें।", "A change could not sync. Review the current status.")}</p>
    )}
    {items.map((item) => {
      const task = item.ASSIGNED || item.REPORTED;
      return <FollowupCard key={task.followup_id} item={item} session={session}
        onRefresh={onRefresh} childName={names?.[task.child_id]} readOnly={readOnly} />;
    })}
  </>;
}

export function PromisesKept({ session, onRefresh, names, readOnly }) {
  const { tr } = useLang();
  const { items, conflicts } = useFollowups();
  return (
    <section className="card stack">
      <h3>{tr("पूरे किए वादे", "Promises Kept")}</h3>
      {items.length === 0 && <p>{tr("अभी कोई फॉलो-अप दर्ज नहीं है।", "No follow-ups recorded yet.")}</p>}
      <FollowupList {...{ items, conflicts, session, onRefresh, names, readOnly }} />
    </section>
  );
}
