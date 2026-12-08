import { RefreshCw, X } from "lucide-react";
import { useLang } from "../lib/i18n.js";
function formatIst(iso, lang) {
  if (!iso) return lang === "en" ? "Not synced yet" : "अभी तक सिंक नहीं हुआ";
  try {
    return new Date(iso).toLocaleString(lang === "en" ? "en-IN" : "hi-IN", {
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
  conflictCount = 0,
  lastSyncAt,
  syncing,
  syncMessage,
  authRequired,
  onSignIn,
  onRetrySync,
  onClose,
}) {
  const { lang, t, tr } = useLang();
  if (!open) return null;

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="sync-panel-title">
      <div className="sheet-panel stack max-h-[90dvh] overflow-y-auto">
        <div className="row-between">
          <h2 id="sync-panel-title">{t("syncPanelTitle")}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="card stack" style={{ background: "var(--bg-warm)", boxShadow: "none" }}>
          <p className="reason-text">
            <strong>{tr("स्थिति:", "Status:")}</strong>{" "}
            {!isOnline
              ? t("statusOffline")
              : pendingCount > 0
                ? `${pendingCount} ${t("statusPending")}`
                : authRequired
                  ? tr("सिंक के लिए लॉगिन करें", "Sign in to sync")
                  : conflictCount
                    ? tr("कुछ बदलाव सिंक नहीं हुए", "Some changes couldn’t sync")
                    : t("statusSafe")}
          </p>
          <p className="muted">
            <strong>{tr("आखिरी सिंक:", "Last sync:")}</strong> {formatIst(lastSyncAt, lang)}
          </p>
          {conflictCount > 0 && (
            <p className="muted" role="status">
              {tr(
                `${conflictCount} बदलाव इस डिवाइस पर सहेजे हैं। फिर से सिंक कर सकते हैं।`,
                `${conflictCount} unsynced changes are saved on this device. You can retry below.`,
              )}
            </p>
          )}
          {(pendingCount > 0 || !conflictCount) && (
            <p className="muted">{pendingCount > 0 ? t("syncPanelPending") : t("syncPanelEmpty")}</p>
          )}
          {syncMessage && (
            <p className="muted" style={{ color: "var(--brand-primary)", fontWeight: 600 }}>
              {syncMessage}
            </p>
          )}
        </div>


        <button
          type="button"
          className="primary-btn"
          onClick={authRequired ? onSignIn : onRetrySync}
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
          <span>
            {syncing
              ? tr("सिंक हो रहा है...", "Syncing...")
              : isOnline
                ? authRequired
                  ? tr("सिंक के लिए लॉगिन करें", "Sign in to sync")
                  : conflictCount
                    ? tr("सिंक फिर से कोशिश करें", "Retry sync")
                    : tr("अभी सिंक करें", "Sync Now")
                : tr("इंटरनेट की प्रतीक्षा में", "Waiting for internet")}
          </span>
        </button>

        <button type="button" className="secondary-btn" onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </div>
  );
}
