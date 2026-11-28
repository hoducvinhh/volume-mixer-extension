export type ErrorCode =
  | "UNSUPPORTED_URL"
  | "INCOGNITO_UNSUPPORTED"
  | "BACKGROUND_TAB_NEEDS_INVOCATION"
  | "DOM_MEDIA_NOT_FOUND"
  | "PLAYBACK_BLOCKED"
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

export const ERROR_CATALOG: Record<ErrorCode, { message: string; recoverable: boolean }> = {
  UNSUPPORTED_URL: {
    message: "Trang này không hỗ trợ điều khiển âm lượng bằng TabSound.",
    recoverable: false,
  },
  INCOGNITO_UNSUPPORTED: {
    message: "TabSound chưa hỗ trợ tab ẩn danh trong phiên bản hiện tại.",
    recoverable: false,
  },
  BACKGROUND_TAB_NEEDS_INVOCATION: {
    message:
      "Tab này cần mở trực tiếp một lần nếu muốn bật TabCapture toàn trang; vẫn có thể Mute/Unmute ngay tại đây.",
    recoverable: true,
  },
  DOM_MEDIA_NOT_FOUND: {
    message:
      "Chưa phát hiện thẻ video/audio chuẩn trên tab nền này; bạn vẫn có thể Mute/Unmute hoặc mở tab để dùng TabCapture.",
    recoverable: true,
  },
  PLAYBACK_BLOCKED: {
    message:
      "Trình duyệt chặn tự phát vì tab chưa được tương tác trực tiếp; hãy mở tab đó một lần để phát.",
    recoverable: true,
  },
  STREAM_ID_FAILED: {
    message: "Không thể capture audio của tab này. Hãy tải lại trang hoặc thử lại.",
    recoverable: true,
  },
  OFFSCREEN_CREATE_FAILED: {
    message: "Không thể khởi tạo audio engine. Hãy thử tắt và bật lại TabSound.",
    recoverable: true,
  },
  GET_USER_MEDIA_FAILED: {
    message: "Không thể kết nối luồng âm thanh của tab. Hãy tải lại trang hoặc bật lại TabSound.",
    recoverable: true,
  },
  AUDIO_CONTEXT_SUSPENDED: {
    message: "Audio engine đang tạm dừng. Hãy tương tác với trang hoặc bật lại điều khiển.",
    recoverable: true,
  },
  STREAM_ENDED: {
    message: "Luồng âm thanh đã dừng. Hãy bật lại TabSound trên tab này.",
    recoverable: true,
  },
  PIPELINE_NOT_FOUND: {
    message: "Tab này chưa có audio pipeline đang hoạt động. Hãy bật lại TabSound.",
    recoverable: true,
  },
  INVALID_PAYLOAD: {
    message: "Dữ liệu điều khiển không hợp lệ.",
    recoverable: false,
  },
  DRM_OR_PROTECTED_AUDIO: {
    message: "Nội dung có bảo vệ bản quyền (DRM) có thể không cho phép điều chỉnh âm lượng.",
    recoverable: false,
  },
  UNKNOWN_ERROR: {
    message: "Đã xảy ra lỗi khi xử lý âm thanh. Hãy thử bật lại TabSound.",
    recoverable: true,
  },
};

/**
 * Typed domain error carrying a stable ErrorCode and recoverability hint.
 */
export class TabSoundError extends Error {
  readonly code: ErrorCode;
  readonly recoverable: boolean;

  constructor(code: ErrorCode, customMessage?: string) {
    const entry = ERROR_CATALOG[code];
    super(customMessage ?? entry.message);
    this.name = "TabSoundError";
    this.code = code;
    this.recoverable = entry.recoverable;
  }
}

export function getErrorInfo(code: ErrorCode, overrideMessage?: string): ErrorInfo {
  const entry = ERROR_CATALOG[code];
  return {
    code,
    message: overrideMessage ?? entry.message,
    recoverable: entry.recoverable,
  };
}

export function toErrorInfo(error: unknown, fallbackCode: ErrorCode = "UNKNOWN_ERROR"): ErrorInfo {
  if (error instanceof TabSoundError) {
    return {
      code: error.code,
      message: error.message,
      recoverable: error.recoverable,
    };
  }

  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (msg.includes("not been invoked") || msg.includes("active tab") || msg.includes("activetab")) {
      return getErrorInfo("BACKGROUND_TAB_NEEDS_INVOCATION");
    }
    if (error.name === "NotAllowedError" || msg.includes("permission")) {
      return getErrorInfo("STREAM_ID_FAILED");
    }
    if (error.name === "NotSupportedError" || msg.includes("drm") || msg.includes("protected")) {
      return getErrorInfo("DRM_OR_PROTECTED_AUDIO");
    }
    if (msg.includes("offscreen")) {
      return getErrorInfo("OFFSCREEN_CREATE_FAILED");
    }
    if (msg.includes("suspended")) {
      return getErrorInfo("AUDIO_CONTEXT_SUSPENDED");
    }
  }

  return getErrorInfo(fallbackCode);
}
