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

export function resolveEffectiveStatus(volume: number, isMuted: boolean): "ACTIVE" | "MUTED" {
  return isMuted || volume === 0 ? "MUTED" : "ACTIVE";
}

export function applyVolumeTransition(
  current: Pick<VolumeStateFields, "volume" | "isMuted" | "lastNonZeroVolume">,
  nextVolume: number,
): VolumeStateFields {
  if (!Number.isFinite(nextVolume) || nextVolume < MIN_VOLUME || nextVolume > MAX_VOLUME) {
    throw new TabSoundError("INVALID_PAYLOAD");
  }
  const normalized = Math.round(nextVolume);
  const fallbackLast = current.lastNonZeroVolume > 0 ? current.lastNonZeroVolume : DEFAULT_VOLUME;

  if (normalized === 0) {
    return {
      volume: 0,
      isMuted: true,
      lastNonZeroVolume: current.volume > 0 ? current.volume : fallbackLast,
      status: "MUTED",
    };
  }

  return {
    volume: normalized,
    isMuted: false,
    lastNonZeroVolume: normalized,
    status: "ACTIVE",
  };
}

export function applyMuteTransition(
  current: Pick<VolumeStateFields, "volume" | "isMuted" | "lastNonZeroVolume">,
  muted: boolean,
): VolumeStateFields {
  const fallbackLast = current.lastNonZeroVolume > 0 ? current.lastNonZeroVolume : DEFAULT_VOLUME;

  if (muted) {
    return {
      volume: 0,
      isMuted: true,
      lastNonZeroVolume: current.volume > 0 ? current.volume : fallbackLast,
      status: "MUTED",
    };
  }

  const restored = current.volume > 0 ? current.volume : fallbackLast;
  return {
    volume: restored,
    isMuted: false,
    lastNonZeroVolume: restored,
    status: "ACTIVE",
  };
}

export function applyResetTransition(): VolumeStateFields {
  return {
    volume: DEFAULT_VOLUME,
    isMuted: false,
    lastNonZeroVolume: DEFAULT_VOLUME,
    status: "ACTIVE",
  };
}
