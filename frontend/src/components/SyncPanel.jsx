import { RefreshCw, X } from "lucide-react";
import { t } from "../lib/i18n.js";

function formatIst(iso) {
  if (!iso) return "अभी तक सिंक नहीं हुआ";
  try {
    return new Date(iso).toLocaleString("hi-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

export default function SyncPanel({
  open,
  isOnline,
  pendingCount,
  lastSyncAt,
  syncing,
  syncMessage,
  onRetrySync,
  onClose,
}) {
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

        <div className="card stack" style={{ background: "var(--bg-warm)", boxShadow: "none" }}>
          <p className="reason-text">
            <strong>स्थिति:</strong>{" "}
            {!isOnline
              ? t("statusOffline")
              : pendingCount > 0
                ? `${pendingCount} ${t("statusPending")}`
                : t("statusSafe")}
          </p>
          <p className="muted">
            <strong>आखिरी सिंक:</strong> {formatIst(lastSyncAt)}
          </p>
          <p className="muted">
            {pendingCount > 0 ? t("syncPanelPending") : t("syncPanelEmpty")}
          </p>
          {syncMessage && (
            <p className="muted" style={{ color: "var(--brand-primary)", fontWeight: 600 }}>
              {syncMessage}
            </p>
          )}
        </div>

        <button
          type="button"
          className="primary-btn"
          onClick={onRetrySync}
          disabled={syncing || !isOnline}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            opacity: syncing || !isOnline ? 0.6 : 1,
          }}
        >
          <RefreshCw size={18} aria-hidden="true" />
          <span>{syncing ? "सिंक हो रहा है..." : isOnline ? "अभी सिंक करें" : "इंटरनेट की प्रतीक्षा में"}</span>
        </button>

        <button type="button" className="secondary-btn" onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </div>
  );
}
