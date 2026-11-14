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

// UI / Offscreen -> Service Worker messages
export interface UiSetVolumeMessage {
  target: "service-worker";
  type: "SET_VOLUME";
  requestId: string;
  tabId: number;
  volume: number;
}

export interface UiSetMuteMessage {
  target: "service-worker";
  type: "SET_MUTE";
  requestId: string;
  tabId: number;
  muted: boolean;
}

export interface UiResetVolumeMessage {
  target: "service-worker";
  type: "RESET_VOLUME";
  requestId: string;
  tabId: number;
}

export interface UiStopCaptureMessage {
  target: "service-worker";
  type: "STOP_CAPTURE";
  requestId: string;
  tabId: number;
}

export interface UiResumeAudioContextMessage {
  target: "service-worker";
  type: "RESUME_AUDIO_CONTEXT";
  requestId: string;
  tabId: number;
}

export interface GetControllerStateMessage {
  target: "service-worker";
  type: "GET_CONTROLLER_STATE";
  requestId: string;
  tabId?: number;
}

export interface RetryCaptureMessage {
  target: "service-worker";
  type: "RETRY_CAPTURE";
  requestId: string;
  tabId: number;
}

export interface CaptureStartedEvent {
  target: "service-worker";
  type: "CAPTURE_STARTED";
  requestId: string;
  pipeline: PipelineStatusInfo;
}

export interface CaptureFailedEvent {
  target: "service-worker";
  type: "CAPTURE_FAILED";
  requestId: string;
  tabId: number;
  errorCode: ErrorCode;
  message: string;
}

export interface PipelineEndedEvent {
  target: "service-worker";
  type: "PIPELINE_ENDED";
  requestId: string;
  tabId: number;
}

export type ServiceWorkerIncomingMessage =
  | UiSetVolumeMessage
  | UiSetMuteMessage
  | UiResetVolumeMessage
  | UiStopCaptureMessage
  | UiResumeAudioContextMessage
  | GetControllerStateMessage
  | RetryCaptureMessage
  | CaptureStartedEvent
  | CaptureFailedEvent
  | PipelineEndedEvent;

// Service Worker -> Controller UI events
export interface SelectTabEvent {
  target: "controller";
  type: "SELECT_TAB";
  requestId: string;
  tabId: number;
  state: TabAudioState;
}

export interface TabStateUpdatedEvent {
  target: "controller";
  type: "TAB_STATE_UPDATED";
  requestId: string;
  state: TabAudioState;
}

export type ControllerIncomingMessage = SelectTabEvent | TabStateUpdatedEvent;

export type RuntimeMessage =
  | OffscreenCommandMessage
  | ServiceWorkerIncomingMessage
  | ControllerIncomingMessage;

let fallbackCounter = 0;

export function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  fallbackCounter += 1;
  return `req-${Date.now()}-${fallbackCounter}`;
}

export function okResult<T>(requestId: string, data: T): CommandSuccess<T> {
  return { ok: true, requestId, data };
}

export function failResult(
  requestId: string,
  errorCode: ErrorCode,
  message: string,
): CommandFailure {
  return { ok: false, requestId, errorCode, message };
}
