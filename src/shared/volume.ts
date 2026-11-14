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

/**
 * Converts a 0..200 percentage into a Web Audio GainNode scalar (0.0..2.0).
 * Rejects out-of-range or non-finite values.
 */
export function volumePercentToGain(volumePercent: number): number {
  if (!Number.isFinite(volumePercent) || volumePercent < MIN_VOLUME || volumePercent > MAX_VOLUME) {
    throw new TabSoundError(
      "INVALID_PAYLOAD",
      `Volume must be between ${MIN_VOLUME} and ${MAX_VOLUME}, received ${volumePercent}.`,
    );
  }
  return volumePercent / 100;
}

/**
 * Clamps and rounds an arbitrary numeric volume input to the integer range 0..200.
 */
export function clampVolumePercent(volumePercent: number): number {
  if (!Number.isFinite(volumePercent)) {
    return DEFAULT_VOLUME;
  }
  return Math.round(Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, volumePercent)));
}
