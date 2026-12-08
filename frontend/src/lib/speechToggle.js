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
} = {}) {
  let activeId = null;
  let activeUtterance = null;

  function stop() {
    const synth = getSpeechSynthesis();
    activeId = null;
    activeUtterance = null;
    if (synth && typeof synth.cancel === "function") {
      synth.cancel();
    }
    onStateChange(null);
  }

  function toggle(scriptId, text, { lang = "hi-IN", rate = 0.92, voice = null } = {}) {
    const synth = getSpeechSynthesis();
    if (!synth) return false;

    if (activeId === scriptId) {
      stop();
      return false;
    }

    if (typeof synth.cancel === "function") {
      synth.cancel();
    }

    const utter = createUtterance(text);
    utter.lang = lang;
    utter.rate = rate;
    if (voice) utter.voice = voice;

    const handleFinish = () => {
      if (activeUtterance !== utter) return;
      activeId = null;
      activeUtterance = null;
      onStateChange(null);
    };

    utter.onend = handleFinish;
    utter.onerror = handleFinish;

    activeId = scriptId;
    activeUtterance = utter;
    onStateChange(scriptId);
    synth.speak(utter);
    return true;
  }

  return {
    toggle,
    stop,
    getActiveId: () => activeId,
  };
}
