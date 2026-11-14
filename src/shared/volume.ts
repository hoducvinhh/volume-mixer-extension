import { DEFAULT_VOLUME, MAX_VOLUME, MIN_VOLUME } from "./constants.ts";
import { TabSoundError } from "./errors.ts";
import type { CaptureStatus } from "./types.ts";

export interface VolumeStateFields {
  volume: number;
  isMuted: boolean;
  lastNonZeroVolume: number;
  status: "ACTIVE" | "MUTED";
}

const VALID_TRANSITIONS: Record<CaptureStatus, ReadonlySet<CaptureStatus>> = {
  NOT_ENABLED: new Set(["NOT_ENABLED", "STARTING", "UNSUPPORTED", "ERROR"]),
  STARTING: new Set(["STARTING", "ACTIVE", "MUTED", "ERROR", "UNSUPPORTED", "NOT_ENABLED"]),
  ACTIVE: new Set(["ACTIVE", "MUTED", "ERROR", "NOT_ENABLED", "UNSUPPORTED"]),
  MUTED: new Set(["ACTIVE", "MUTED", "ERROR", "NOT_ENABLED", "UNSUPPORTED"]),
  ERROR: new Set(["ERROR", "STARTING", "NOT_ENABLED", "UNSUPPORTED"]),
  UNSUPPORTED: new Set(["UNSUPPORTED", "STARTING", "NOT_ENABLED"]),
};

/**
 * Checks whether a status transition is allowed by the capture state machine.
 */
export function canTransitionStatus(from: CaptureStatus, to: CaptureStatus): boolean {
  return VALID_TRANSITIONS[from].has(to);
}
