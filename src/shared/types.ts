import type { ErrorCode } from "./errors.ts";

export type CaptureStatus =
  | "NOT_ENABLED"
  | "STARTING"
  | "ACTIVE"
  | "MUTED"
  | "ERROR"
  | "UNSUPPORTED";

export type ControlMode = "tabCapture" | "dom";

export type PlaybackState = "playing" | "paused";

export interface TabAudioState {
  tabId: number;
  title?: string;
  url?: string;
  faviconUrl?: string;
  volume: number; // 0..200
  isMuted: boolean;
  lastNonZeroVolume: number; // 1..200
  status: CaptureStatus;
  controlMode?: ControlMode;
  playbackState?: PlaybackState;
  hasControllableMedia?: boolean;
  boostLimited?: boolean;
  startedAt: number;
  updatedAt: number;
  hasAudioTrack?: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
}

export interface PipelineStatusInfo {
  tabId: number;
  volume: number;
  isMuted: boolean;
  lastNonZeroVolume: number;
  status: CaptureStatus;
  hasAudioTrack: boolean;
  audioContextState: AudioContextState;
}

export interface SessionSnapshot {
  tabAudioStates: Record<string, TabAudioState>;
}

export interface TabMetadata {
  tabId: number;
  title?: string;
  url?: string;
  faviconUrl?: string;
}
