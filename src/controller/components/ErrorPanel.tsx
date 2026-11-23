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
  return <section className="error-panel" />;
}
