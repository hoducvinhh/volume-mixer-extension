export type ErrorCode =
  | "UNSUPPORTED_URL"
  | "INCOGNITO_UNSUPPORTED"
  | "STREAM_ID_FAILED"
  | "OFFSCREEN_CREATE_FAILED"
  | "GET_USER_MEDIA_FAILED"
  | "AUDIO_CONTEXT_SUSPENDED"
  | "STREAM_ENDED"
  | "PIPELINE_NOT_FOUND"
  | "INVALID_PAYLOAD"
  | "DRM_OR_PROTECTED_AUDIO"
  | "UNKNOWN_ERROR";

export interface ErrorInfo {
  code: ErrorCode;
  message: string;
  recoverable: boolean;
}
