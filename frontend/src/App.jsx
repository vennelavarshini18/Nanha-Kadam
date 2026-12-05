import { useEffect, useState } from "react";
import { db } from "./db/dexie.js";
import { resetDemoData, seedIfEmpty } from "./db/seed.js";

const schemaVersion = import.meta.env.SCHEMA_VERSION ?? "0.1.0";

export default function App() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [seedInfo, setSeedInfo] = useState({ status: "loading", childCount: 0, scope: "AWW", wardId: "ward_3" });
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    seedIfEmpty({ scope: "AWW", wardId: "ward_3" })
      .then((info) => {
        setSeedInfo({ status: "ready", ...info });
      })
      .catch((err) => {
        console.error("Failed to initialize IndexedDB seed:", err);
        setSeedInfo((prev) => ({ ...prev, status: "error", error: err.message }));
      });
  }, []);

  useEffect(() => {
    const updateStatus = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", updateStatus);
    window.addEventListener("offline", updateStatus);
    return () => {
      window.removeEventListener("online", updateStatus);
      window.removeEventListener("offline", updateStatus);
    };
  }, []);

  async function handleDemoReset() {
    setResetting(true);
    try {
      const info = await resetDemoData();
      setSeedInfo({ status: "ready", ...info });
    } catch (err) {
      console.error("Demo reset failed:", err);
    } finally {
      setResetting(false);
    }
  }

  async function handleSwitchBundle(scope, wardId) {
    setResetting(true);
    try {
      const info = await resetDemoData({ scope, wardId });
      setSeedInfo({ status: "ready", ...info });
    } catch (err) {
      console.error("Bundle switch failed:", err);
    } finally {
      setResetting(false);
    }
  }

  return (
    <main className="shell">
      <header className="status-row">
        <span className={`status-badge ${isOnline ? "online" : "offline"}`} role="status">
          {isOnline ? "ऑनलाइन" : "ऑफ़लाइन"}
        </span>
      </header>
      <section className="welcome" aria-labelledby="app-title">
        <p className="eyebrow">आंगनवाड़ी सहयोग</p>
        <h1 id="app-title">नन्हा कदम</h1>
        <p>बच्चों के स्वस्थ विकास के लिए आपका साथी।</p>
        <p className="schema-version">स्कीमा संस्करण: {schemaVersion}</p>
        <p className="schema-version">
          डेटा: {seedInfo.status === "ready" ? `${seedInfo.scope} (${seedInfo.wardId || "all"}) — ${seedInfo.childCount} बच्चे` : seedInfo.status}
        </p>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.75rem" }}>
          <button type="button" onClick={handleDemoReset} disabled={resetting}>
            {resetting ? "रीसेट हो रहा है..." : "डेमो रीसेट"}
          </button>
          <button type="button" onClick={() => handleSwitchBundle("AWW", "ward_3")} disabled={resetting}>
            AWW (Ward 3)
          </button>
          <button type="button" onClick={() => handleSwitchBundle("MUKHYA_SEVIKA", null)} disabled={resetting}>
            Supervisor (All 5)
          </button>
        </div>
      </section>
    </main>
  );
}
