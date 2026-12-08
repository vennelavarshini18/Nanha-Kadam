export function selectLocalSpeechVoice(voices, locale) {
  const language = locale.toLowerCase();
  const local = voices.filter((voice) => voice.localService);
  return local.find((voice) => voice.lang.toLowerCase() === language)
    || local.find((voice) => voice.lang.toLowerCase().split(/[-_]/)[0] === language.split("-")[0]);
}

/**
 * Reusable Web Speech API toggle controller with safe cancellation,
 * stale-utterance guarding, and unmount cleanup.
 */
export function createSpeechToggleController({
  getSpeechSynthesis = () =>
    typeof window !== "undefined" && "speechSynthesis" in window
      ? window.speechSynthesis
      : null,
  createUtterance = (text) => new SpeechSynthesisUtterance(text),
  onStateChange = () => {},
  onError = () => {},
  startTimeoutMs = 0,
} = {}) {
  let activeId = null;
  let activeUtterance = null;
  let startTimer;

  function reset() {
    clearTimeout(startTimer);
    activeId = null;
    activeUtterance = null;
  }

  function stop() {
    reset();
    getSpeechSynthesis()?.cancel?.();
    onStateChange(null);
  }

  function toggle(scriptId, text, { lang = "hi-IN", rate = 0.92, voice = null, volume = 1 } = {}) {
    const synth = getSpeechSynthesis();
    if (!synth) return false;

    if (activeId === scriptId) {
      stop();
      return false;
    }

    reset();
    synth.cancel?.();

    const utter = createUtterance(text);
    utter.lang = lang;
    utter.rate = rate;
    utter.volume = volume;
    if (voice) utter.voice = voice;

    const handleFinish = () => {
      if (activeUtterance !== utter) return false;
      reset();
      onStateChange(null);
      return true;
    };

    utter.onstart = () => {
      if (activeUtterance === utter) clearTimeout(startTimer);
    };
    utter.onend = handleFinish;
    utter.onerror = ({ error } = {}) => {
      if (handleFinish()) onError(error);
    };

    activeId = scriptId;
    activeUtterance = utter;
    onStateChange(scriptId);
    if (startTimeoutMs > 0) {
      startTimer = setTimeout(() => {
        stop();
        onError("start-timeout");
      }, startTimeoutMs);
    }
    try {
      if (synth.paused) synth.resume();
      synth.speak(utter);
    } catch {
      handleFinish();
      onError("synthesis-failed");
      return false;
    }
    return true;
  }

  return {
    toggle,
    stop,
    getActiveId: () => activeId,
  };
}
