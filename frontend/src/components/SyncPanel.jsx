import { X } from "lucide-react";
import { t } from "../lib/i18n.js";

export default function SyncPanel({ open, isOnline, pendingCount, onClose }) {
  if (!open) return null;

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="sync-panel-title">
      <div className="sheet-panel stack">
        <div className="row-between">
          <h2 id="sync-panel-title">{t("syncPanelTitle")}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="card" style={{ background: "var(--bg-warm)", boxShadow: "none" }}>
          <p className="reason-text">
            <strong>स्थिति:</strong>{" "}
            {!isOnline
              ? t("statusOffline")
              : pendingCount > 0
                ? `${pendingCount} ${t("statusPending")}`
                : t("statusSafe")}
          </p>
          <p className="muted" style={{ marginTop: "6px" }}>
            {pendingCount > 0 ? t("syncPanelPending") : t("syncPanelEmpty")}
          </p>
        </div>

        <button type="button" className="primary-btn" onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </div>
  );
}
