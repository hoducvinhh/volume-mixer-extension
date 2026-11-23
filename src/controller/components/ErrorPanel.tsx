import { ERROR_CATALOG, type ErrorCode } from "../../shared/errors.ts";

interface ErrorPanelProps {
  status: "ERROR" | "UNSUPPORTED";
  errorCode?: ErrorCode;
  errorMessage?: string;
  isBusy?: boolean;
  onRetry?: () => void;
  onResumeAudio?: () => void;
  onClose: () => void;
}

export function ErrorPanel({
  status,
  errorCode,
  errorMessage,
  isBusy = false,
  onRetry,
  onResumeAudio,
  onClose,
}: ErrorPanelProps) {
  const catalogEntry = errorCode ? ERROR_CATALOG[errorCode] : undefined;
  const message =
    errorMessage ??
    catalogEntry?.message ??
    (status === "UNSUPPORTED"
      ? ERROR_CATALOG.UNSUPPORTED_URL.message
      : ERROR_CATALOG.UNKNOWN_ERROR.message);

  const isRecoverable = status === "ERROR" && (catalogEntry?.recoverable ?? true);
  const showResume = status === "ERROR" && errorCode === "AUDIO_CONTEXT_SUSPENDED" && onResumeAudio;

  return (
    <section className="error-panel" role="alert">
      <div className="error-icon-wrap" aria-hidden="true">
        <svg className="error-icon" viewBox="0 0 24 24" fill="none">
          <path
            d="M12 3.5 21 19.5H3L12 3.5Zm0 6v4.5m0 2.5h.01"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <h2 className="error-title">
        {status === "UNSUPPORTED" ? "Trang không được hỗ trợ" : "Không thể xử lý âm thanh"}
      </h2>
      <p className="error-message">{message}</p>

      <div className="error-actions">
        {showResume && (
          <button
            type="button"
            className="action-btn action-btn--primary"
            disabled={isBusy}
            onClick={onResumeAudio}
          >
            Kích hoạt lại audio
          </button>
        )}
        {isRecoverable && onRetry && (
          <button
            type="button"
            className="action-btn action-btn--primary"
            disabled={isBusy}
            onClick={onRetry}
          >
            Retry
          </button>
        )}
        <button type="button" className="action-btn action-btn--ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}
