import type { ErrorCode } from "./errors.ts";

export type CaptureStatus =
  | "NOT_ENABLED"
  | "STARTING"
  | "ACTIVE"
  | "MUTED"
  | "ERROR"
  | "UNSUPPORTED";

export interface TabAudioState {
  tabId: number;
  title?: string;
  url?: string;
  faviconUrl?: string;
  volume: number; // 0..200
  isMuted: boolean;
  lastNonZeroVolume: number; // 1..200
  status: CaptureStatus;
  startedAt: number;
  updatedAt: number;
  hasAudioTrack?: boolean;
  errorCode?: ErrorCode;
  errorMessage?: string;
}
