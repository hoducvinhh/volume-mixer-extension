import type { ErrorCode } from "./errors.ts";
import type { PipelineStatusInfo, TabAudioState } from "./types.ts";

export type MessageTarget = "service-worker" | "offscreen" | "controller";

export interface CommandSuccess<T> {
  ok: true;
  requestId: string;
  data: T;
}

export interface CommandFailure {
  ok: false;
  requestId: string;
  errorCode: ErrorCode;
  message: string;
}

export type CommandResult<T = unknown> = CommandSuccess<T> | CommandFailure;

// Service Worker -> Offscreen commands
export interface StartCaptureMessage {
  target: "offscreen";
  type: "START_CAPTURE";
  requestId: string;
  tabId: number;
  streamId: string;
  initialVolume: number;
}

export interface OffscreenSetVolumeMessage {
  target: "offscreen";
  type: "SET_VOLUME";
  requestId: string;
  tabId: number;
  volume: number;
}

export interface OffscreenSetMuteMessage {
  target: "offscreen";
  type: "SET_MUTE";
  requestId: string;
  tabId: number;
  muted: boolean;
}

export interface OffscreenResetVolumeMessage {
  target: "offscreen";
  type: "RESET_VOLUME";
  requestId: string;
  tabId: number;
}

export interface OffscreenStopCaptureMessage {
  target: "offscreen";
  type: "STOP_CAPTURE";
  requestId: string;
  tabId: number;
}

export interface GetPipelineStatusMessage {
  target: "offscreen";
  type: "GET_PIPELINE_STATUS";
  requestId: string;
  tabId?: number;
}

export interface OffscreenResumeAudioContextMessage {
  target: "offscreen";
  type: "RESUME_AUDIO_CONTEXT";
  requestId: string;
  tabId: number;
}

export type OffscreenCommandMessage =
  | StartCaptureMessage
  | OffscreenSetVolumeMessage
  | OffscreenSetMuteMessage
  | OffscreenResetVolumeMessage
  | OffscreenStopCaptureMessage
  | GetPipelineStatusMessage
  | OffscreenResumeAudioContextMessage;
