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
