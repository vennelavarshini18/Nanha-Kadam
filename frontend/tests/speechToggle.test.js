import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createSpeechToggleController, selectLocalSpeechVoice } from "../src/lib/speechToggle.js";

function createMockSpeechEnv() {
  const calls = { speak: [], cancel: 0 };
  const states = [];
  const synth = {
    cancel() {
      calls.cancel += 1;
    },
    speak(utter) {
      calls.speak.push(utter);
    },
  };
  const controller = createSpeechToggleController({
    getSpeechSynthesis: () => synth,
    createUtterance: (text) => ({ text, lang: "", rate: 1, onend: null, onerror: null }),
    onStateChange: (id) => states.push(id),
  });
  return { controller, calls, states };
}

test("Listen toggle: initial state is idle with no audio playing", () => {
  const { controller, calls, states } = createMockSpeechEnv();
  assert.equal(controller.getActiveId(), null);
  assert.equal(calls.speak.length, 0);
  assert.equal(calls.cancel, 0);
  assert.deepEqual(states, []);
});

test("Listen toggle: clicking Listen starts playback and sets active state", () => {
  const { controller, calls, states } = createMockSpeechEnv();
  const started = controller.toggle("scr_0_6m_ebf", "केवल माँ का दूध पिलाएँ।");

  assert.equal(started, true);
  assert.equal(controller.getActiveId(), "scr_0_6m_ebf");
  assert.equal(calls.speak.length, 1);
  assert.equal(calls.speak[0].text, "केवल माँ का दूध पिलाएँ।");
  assert.equal(calls.speak[0].lang, "hi-IN");
  assert.deepEqual(states, ["scr_0_6m_ebf"]);
});

test("Listen toggle OFF: clicking Listen while playing immediately cancels speech and resets state", () => {
  const { controller, calls, states } = createMockSpeechEnv();
  controller.toggle("scr_0_6m_ebf", "केवल माँ का दूध पिलाएँ।");
  assert.equal(calls.speak.length, 1);

  const startedAgain = controller.toggle("scr_0_6m_ebf", "केवल माँ का दूध पिलाएँ।");
  assert.equal(startedAgain, false);
  assert.equal(calls.cancel, 2); // 1 before starting + 1 on toggle OFF
  assert.equal(calls.speak.length, 1); // must NOT re-speak on toggle OFF
  assert.equal(controller.getActiveId(), null);
  assert.deepEqual(states, ["scr_0_6m_ebf", null]);
});

test("Listen toggle: natural completion (onend) and error (onerror) reset state cleanly", () => {
  const { controller, calls, states } = createMockSpeechEnv();

  controller.toggle("scr_1", "पहला संदेश");
  assert.equal(controller.getActiveId(), "scr_1");
  calls.speak[0].onend();
  assert.equal(controller.getActiveId(), null);

  // Next click starts fresh in a single click
  const restarted = controller.toggle("scr_1", "पहला संदेश");
  assert.equal(restarted, true);
  assert.equal(controller.getActiveId(), "scr_1");

  // Error resets cleanly
  calls.speak[1].onerror();
  assert.equal(controller.getActiveId(), null);
  assert.deepEqual(states, ["scr_1", null, "scr_1", null]);
});

test("Listen toggle: switching scripts ignores stale onend from cancelled utterance", () => {
  const { controller, calls } = createMockSpeechEnv();

  controller.toggle("scr_1", "पहला संदेश");
  const firstUtter = calls.speak[0];

  controller.toggle("scr_2", "दूसरा संदेश");
  assert.equal(controller.getActiveId(), "scr_2");

  // Stale onend from cancelled first utterance must not clear scr_2
  firstUtter.onend();
  assert.equal(controller.getActiveId(), "scr_2");
});

test("Listen toggle: stop() on unmount cancels active playback and resets state", () => {
  const { controller, calls, states } = createMockSpeechEnv();
  controller.toggle("scr_1", "संदेश");
  assert.equal(controller.getActiveId(), "scr_1");

  controller.stop();
  assert.equal(calls.cancel, 2);
  assert.equal(controller.getActiveId(), null);
  assert.deepEqual(states, ["scr_1", null]);
});

test("Answer audio chooses a local voice in the requested language", () => {
  const voices = [
    { lang: "hi-IN", localService: false },
    { lang: "en-GB", localService: true },
    { lang: "en-IN", localService: true },
    { lang: "hi", localService: true },
  ];
  assert.equal(selectLocalSpeechVoice(voices, "hi-IN"), voices[3]);
  assert.equal(selectLocalSpeechVoice(voices, "en-IN"), voices[2]);
  assert.equal(selectLocalSpeechVoice(voices.slice(0, 3), "hi-IN"), undefined);
});

test("Answer audio resumes a paused engine and plays at full volume", () => {
  const calls = [];
  const voice = { lang: "hi-IN", localService: true };
  const synth = {
    paused: true,
    resume() { calls.push("resumed"); this.paused = false; },
    speak(utterance) { calls.push(utterance); },
  };
  const audio = createSpeechToggleController({
    getSpeechSynthesis: () => synth,
    createUtterance: (text) => ({ text }),
  });
  assert.equal(audio.toggle("answer", "यह जवाब है।", { voice }), true);
  assert.equal(calls[0], "resumed");
  assert.equal(calls[1].voice, voice);
  assert.equal(calls[1].volume, 1);
});

test("Answer audio recovers when the engine never starts or rejects playback", async () => {
  let utterance;
  let cancelCount = 0;
  const synth = { speak: (utter) => { utterance = utter; }, cancel: () => { cancelCount += 1; } };
  const errors = [];
  let reportError;
  const firstError = new Promise((resolve) => { reportError = resolve; });
  const audio = createSpeechToggleController({
    getSpeechSynthesis: () => synth,
    createUtterance: (text) => ({ text }),
    onError: (error) => { errors.push(error); reportError(); },
    startTimeoutMs: 10,
  });
  audio.toggle("answer", "Playback never starts");
  await firstError;
  assert.equal(audio.getActiveId(), null);
  assert.equal(cancelCount, 2);
  assert.deepEqual(errors, ["start-timeout"]);

  audio.toggle("answer", "The engine can be retried");
  utterance.onstart();
  utterance.onerror({ error: "audio-hardware" });
  assert.equal(audio.getActiveId(), null);
  assert.deepEqual(errors, ["start-timeout", "audio-hardware"]);
});

test("AbhyasView wires speechToggle controller, aria-pressed, and unmount cleanup", () => {
  const viewPath = path.resolve("src/components/AbhyasView.jsx");
  const src = fs.readFileSync(viewPath, "utf8");
  assert.match(src, /createSpeechToggleController/);
  assert.match(src, /speechControllerRef\.current\?\.stop\(\)/);
  assert.match(src, /aria-pressed=\{speakingId === sc\.script_id\}/);
});
