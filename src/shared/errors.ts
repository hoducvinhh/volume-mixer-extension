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

export const ERROR_CATALOG: Record<ErrorCode, { message: string; recoverable: boolean }> = {
  UNSUPPORTED_URL: {
    message: "Trang này không hỗ trợ điều khiển âm lượng bằng TabSound.",
    recoverable: false,
  },
  INCOGNITO_UNSUPPORTED: {
    message: "TabSound chưa hỗ trợ tab ẩn danh trong phiên bản hiện tại.",
    recoverable: false,
  },
  STREAM_ID_FAILED: {
    message: "Không thể capture audio của tab này. Hãy tải lại trang hoặc thử tab khác.",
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
