import { useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";
import { useLang } from "../lib/i18n.js";
import { selectLocalHindiVoice } from "../lib/referralVoice.js";
import { createSpeechToggleController } from "../lib/speechToggle.js";

export default function ReferralVoice({ text }) {
  const { tr } = useLang();
  const [speaking, setSpeaking] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const controller = useRef(null);

  if (!controller.current) {
    controller.current = createSpeechToggleController({
      onStateChange: (id) => setSpeaking(Boolean(id)),
      onError: (event) => {
        if (event?.error !== "canceled" && event?.error !== "interrupted") setErrorMessage("playback");
      },
    });
  }

  useEffect(() => {
    const speech = controller.current;
    // Some browsers populate their voice list asynchronously after the first request.
    window.speechSynthesis?.getVoices();
    return () => {
      if (speech.getActiveId()) speech.stop();
    };
  }, []);

  function toggle() {
    if (controller.current.getActiveId()) {
      controller.current.stop();
      return;
    }

    const voice = selectLocalHindiVoice(window.speechSynthesis?.getVoices() || []);
    if (!voice) {
      setErrorMessage("unavailable");
      return;
    }

    setErrorMessage(null);
    controller.current.toggle("referral", text, { voice });
  }

  return (
    <div className="stack">
      <button
        type="button"
        className="secondary-btn inline-flex items-center justify-center gap-2"
        onClick={toggle}
      >
        {speaking ? <Square size={18} aria-hidden="true" /> : <Volume2 size={18} aria-hidden="true" />}
        {speaking ? tr("सुनना बंद करें", "Stop playback") : tr("हिंदी संदेश सुनें", "Listen in Hindi")}
      </button>
      {errorMessage && (
        <p role="alert">
          {errorMessage === "unavailable"
            ? tr("इस डिवाइस पर हिंदी आवाज़ उपलब्ध नहीं है। नीचे संदेश पढ़ें।", "A local Hindi voice is unavailable on this device. Read the message below.")
            : tr("संदेश सुनाया नहीं जा सका। दोबारा कोशिश करें या नीचे पढ़ें।", "Could not play the message. Try again or read it below.")}
        </p>
      )}
      <details open={errorMessage ? true : undefined}>
        <summary>{tr("हिंदी संदेश का पाठ", "Hindi message transcript")}</summary>
        <p lang="hi">{text}</p>
        <p className="muted">
          {tr("WhatsApp पर वॉइस नोट रिकॉर्ड करते समय यह संदेश पढ़ सकते हैं।", "You can read this message when recording a voice note in WhatsApp.")}
        </p>
      </details>
    </div>
  );
}
