import { useEffect, useState } from "react";
import { ensureDbReady } from "./db/dexie.js";

const schemaVersion = import.meta.env.SCHEMA_VERSION ?? "0.1.0";

export default function App() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    ensureDbReady().catch((err) => {
      console.error("Failed to initialize IndexedDB:", err);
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
      </section>
    </main>
  );
}
