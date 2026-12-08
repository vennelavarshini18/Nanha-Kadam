import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FileText, Pause, Play, RotateCcw, Volume2 } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { fetchAudioManifest, selectSunaiyeScript } from "../lib/sunaiye.js";
import { resolveUserId } from "../lib/syncClient.js";
import TeachBack from "./TeachBack.jsx";

export default function SunaiyePlayer({
  child,
  risk,
  session = null,
  plays = [],
  readOnly = false,
  onLogged = null,
}) {
  const { tr } = useLang();
  const script = useMemo(
    () =>
      selectSunaiyeScript({
        actionCode: risk?.action?.action_code || "",
        trigger: risk?.trigger || "",
        ageBand: risk?.ageBand || "6_24M",
        child,
      }),
    [risk?.action?.action_code, risk?.trigger, risk?.ageBand, child],
  );

  const [manifestMap, setManifestMap] = useState({});
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [mode, setMode] = useState("IDLE"); // IDLE | AUDIO | TTS | TEXT_ONLY
  const [showTranscript, setShowTranscript] = useState(false);
  const [savingPlay, setSavingPlay] = useState(false);
  const [loggedPlay, setLoggedPlay] = useState(() =>
    (plays || []).some((p) => !p.deleted_at && p.audio_id === script?.script_id && p.completed),
  );
  const audioRef = useRef(null);
  const startMsRef = useRef(0);

  useEffect(() => {
    setLoggedPlay(
      (plays || []).some((p) => !p.deleted_at && p.audio_id === script?.script_id && p.completed),
    );
  }, [plays, script?.script_id]);

  useEffect(() => {
    let cancelled = false;
    fetchAudioManifest(session).then((map) => {
      if (!cancelled && map) setManifestMap(map);
    });
    return () => {
      cancelled = true;
      if (audioRef.current) {
        audioRef.current.pause();
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [session]);

  if (!script) return null;

  const asset = manifestMap[script.script_id];
  const audioSrc = asset?.url || `/audio/${script.script_id}.ogg`;

  function speakFallback(text, rate) {
    if (typeof window !== "undefined" && "speechSynthesis" in window && text) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "hi-IN";
      utter.rate = rate;
      utter.onend = () => setPlaying(false);
      utter.onerror = () => {
        setPlaying(false);
        setMode("TEXT_ONLY");
        setShowTranscript(true);
      };
      setMode("TTS");
      setPlaying(true);
      window.speechSynthesis.speak(utter);
      return;
    }
    setPlaying(false);
    setMode("TEXT_ONLY");
    setShowTranscript(true);
  }

  async function handlePlayPause() {
    if (playing) {
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      setPlaying(false);
      return;
    }

    startMsRef.current = Date.now();
    const audioEl = audioRef.current;
    if (audioEl && mode !== "TTS" && mode !== "TEXT_ONLY") {
      try {
        audioEl.playbackRate = speed;
        setMode("AUDIO");
        await audioEl.play();
        setPlaying(true);
        return;
      } catch {
        // Fallback to SpeechSynthesis or text below
      }
    }
    speakFallback(script.script_hi, speed);
  }

  function handleReplay() {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setPlaying(false);
    startMsRef.current = Date.now();
    const audioEl = audioRef.current;
    if (audioEl && mode === "AUDIO") {
      audioEl.playbackRate = speed;
      audioEl.play().then(() => setPlaying(true)).catch(() => speakFallback(script.script_hi, speed));
      return;
    }
    speakFallback(script.script_hi, speed);
  }

  function handleToggleSpeed() {
    const nextSpeed = speed === 1 ? 0.8 : 1;
    setSpeed(nextSpeed);
    if (audioRef.current) {
      audioRef.current.playbackRate = nextSpeed;
    }
    if (playing && mode === "TTS") {
      speakFallback(script.script_hi, nextSpeed);
    }
  }

  async function handleMarkPlayed() {
    if (readOnly) return;
    setSavingPlay(true);
    try {
      const nowIso = new Date().toISOString();
      const elapsedSec = startMsRef.current
        ? Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000))
        : Number(asset?.duration_s || 30);
      const playId = createId(ID_PREFIXES.counselling_plays);
      const meta = buildSyncMeta({ updated_at: nowIso });
      const row = {
        play_id: playId,
        child_id: child.child_id,
        ward_id: child.ward_id,
        audio_id: script.script_id,
        user_id: resolveUserId(session),
        ts: nowIso,
        duration_sec: elapsedSec,
        completed: true,
        ...meta,
      };
      const syncRow = {
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "counselling_plays",
        record_id: playId,
        operation: "INSERT",
        status: "PENDING",
        created_at: nowIso,
        payload: row,
        ...meta,
      };

      await db.transaction("rw", db.counselling_plays, db.sync_queue, async () => {
        await db.counselling_plays.put(row);
        await db.sync_queue.put(syncRow);
      });
      setLoggedPlay(true);
      if (onLogged) await onLogged(row);
    } finally {
      setSavingPlay(false);
    }
  }

  return (
    <div className="card stack" aria-label={tr("सुनिए परामर्श प्लेयर", "Sunaiye Counselling Player")}>
      <div className="row-between">
        <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <Volume2 size={18} color="var(--brand-primary)" aria-hidden="true" />
          <span>{tr("सुनिए — माँ को सुनाएं", "Sunaiye — Play for Mother")}</span>
        </strong>
        {loggedPlay && (
          <span className="tier-inline tier-inline-GREEN">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{tr("सुना दिया ✓", "Played ✓")}</span>
          </span>
        )}
      </div>

      <div>
        <strong style={{ fontSize: "15px" }}>{script.title_hi}</strong>
        <p className="muted" style={{ marginTop: "2px" }}>
          {script.key_takeaway_hi}
        </p>
      </div>

      <div
        className="info-pill"
        style={{ justifyContent: "flex-start", gap: "6px", width: "100%", borderRadius: "10px", padding: "8px 10px" }}
      >
        <Volume2 size={15} aria-hidden="true" />
        <span>
          {tr("फोन की आवाज़ बढ़ाएं — शांत जगह में पास बैठकर सुनाएं", "Turn up phone volume — play beside the caregiver")}
        </span>
      </div>

      <audio
        ref={audioRef}
        src={audioSrc}
        preload="none"
        onEnded={() => setPlaying(false)}
        onError={() => {
          if (playing) {
            speakFallback(script.script_hi, speed);
          }
        }}
      />

      <div className="pill-row" style={{ gap: "8px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="primary-btn"
          onClick={handlePlayPause}
          style={{ width: "auto", padding: "10px 16px", display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
          <span>{playing ? tr("रोकें", "Pause") : tr("सुनिए (चलाएं)", "Play Audio")}</span>
        </button>

        <button
          type="button"
          className="secondary-btn"
          onClick={handleReplay}
          aria-label={tr("दोबारा सुनें", "Replay")}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <RotateCcw size={16} aria-hidden="true" />
          <span>{tr("दोबारा", "Replay")}</span>
        </button>

        <button
          type="button"
          className="secondary-btn"
          onClick={handleToggleSpeed}
          aria-label={tr("गति बदलें", "Toggle speed")}
        >
          {speed === 1 ? "1×" : "0.8×"}
        </button>

        <button
          type="button"
          className="secondary-btn"
          onClick={() => setShowTranscript((v) => !v)}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <FileText size={16} aria-hidden="true" />
          <span>{showTranscript ? tr("पाठ छिपाएं", "Hide Text") : tr("पाठ पढ़ें", "Transcript")}</span>
        </button>
      </div>

      {mode === "TEXT_ONLY" && (
        <p className="muted" style={{ fontSize: "12px" }}>
          {tr(
            "इस डिवाइस पर आवाज़ उपलब्ध नहीं है — नीचे दिया हिंदी पाठ पढ़कर सुनाएं।",
            "Speech playback unavailable on this device — read the Hindi script aloud below.",
          )}
        </p>
      )}

      {showTranscript && (
        <div className="action-box stack" style={{ gap: "6px" }}>
          <p className="reason-text" style={{ whiteSpace: "pre-line", fontSize: "15px" }}>
            {script.script_hi}
          </p>
          <p className="muted" style={{ fontSize: "12px" }}>
            {tr("स्रोत:", "Source:")} {script.source_citation || script.source}
          </p>
        </div>
      )}

      {!readOnly && session?.scope === "AWW" && (
        <TeachBack key={`${child.child_id}:${script.script_id}`} script={script} session={session} />
      )}

      {!loggedPlay && !readOnly && (
        <button
          type="button"
          className="secondary-btn"
          onClick={handleMarkPlayed}
          disabled={savingPlay}
          style={{ borderColor: "var(--brand-primary)", color: "var(--brand-primary)", fontWeight: 700 }}
        >
          {savingPlay ? tr("सहेज रहे हैं...", "Saving...") : tr("सुना दिया ✓ (परामर्श दर्ज करें)", "Marked Played ✓")}
        </button>
      )}
    </div>
  );
}
