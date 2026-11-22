import type { CaptureStatus } from "../../shared/types.ts";

interface StatusBadgeProps {
  status: CaptureStatus;
}

const STATUS_CONFIG: Record<CaptureStatus, { label: string; className: string }> = {
  NOT_ENABLED: { label: "Stopped", className: "status-badge--stopped" },
  STARTING: { label: "Starting", className: "status-badge--starting" },
  ACTIVE: { label: "Active", className: "status-badge--active" },
  MUTED: { label: "Muted", className: "status-badge--muted" },
  ERROR: { label: "Error", className: "status-badge--error" },
  UNSUPPORTED: { label: "Unsupported", className: "status-badge--unsupported" },
};

function StatusIcon({ status }: { status: CaptureStatus }) {
  switch (status) {
    case "ACTIVE":
      return (
        <svg className="status-icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="5" fill="currentColor" />
        </svg>
      );
    case "MUTED":
      return (
        <svg className="status-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M3 6.2h2.6L9 3.3v9.4L5.6 9.8H3V6.2Zm8.5.3 2.5 3m0-3-2.5 3"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "STARTING":
      return (
        <svg className="status-icon status-icon--spin" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
          <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case "ERROR":
    case "UNSUPPORTED":
      return (
        <svg className="status-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M8 2.5 14 13H2L8 2.5Zm0 4v3m0 1.8h.01"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "NOT_ENABLED":
      return (
        <svg className="status-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
  }
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const cfg = STATUS_CONFIG[status];
  return (
    <span className={`status-badge ${cfg.className}`} role="status" aria-live="polite">
      <StatusIcon status={status} />
      <span>{cfg.label}</span>
    </span>
  );
}
