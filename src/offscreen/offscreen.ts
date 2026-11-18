import { toErrorInfo } from "../shared/errors.ts";
import {
  createRequestId,
  failResult,
  okResult,
  type CommandResult,
  type OffscreenCommandMessage,
} from "../shared/messages.ts";
import { validateOffscreenMessage } from "../shared/validators.ts";
import { AudioEngine } from "./audio-engine.ts";

const engine = new AudioEngine({
  onPipelineEnded: (tabId) => {
    void chrome.runtime
      .sendMessage({
        target: "service-worker",
        type: "PIPELINE_ENDED",
        requestId: createRequestId(),
        tabId,
      })
      .catch(() => {
        // Service worker may wake lazily or tab may already be removed.
      });
  },
});

async function handleOffscreenCommand(message: OffscreenCommandMessage): Promise<CommandResult> {
  try {
    switch (message.type) {
      case "START_CAPTURE": {
        const status = await engine.startCapture(
          message.tabId,
          message.streamId,
          message.initialVolume,
        );
        return okResult(message.requestId, status);
      }
      case "SET_VOLUME": {
        const status = engine.setVolume(message.tabId, message.volume);
        return okResult(message.requestId, status);
      }
      case "SET_MUTE": {
        const status = engine.setMute(message.tabId, message.muted);
        return okResult(message.requestId, status);
      }
      case "RESET_VOLUME": {
        const status = engine.resetVolume(message.tabId);
        return okResult(message.requestId, status);
      }
      case "STOP_CAPTURE": {
        const result = await engine.stopCapture(message.tabId);
        return okResult(message.requestId, result);
      }
      case "GET_PIPELINE_STATUS": {
        const status = engine.getStatus(message.tabId);
        return okResult(message.requestId, status);
      }
      case "RESUME_AUDIO_CONTEXT": {
        const status = await engine.resumeAudioContext(message.tabId);
        return okResult(message.requestId, status);
      }
    }
  } catch (error) {
    const info = toErrorInfo(error);
    return failResult(message.requestId, info.code, info.message);
  }
}

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
  if (
    typeof rawMessage !== "object" ||
    rawMessage === null ||
    (rawMessage as { target?: unknown }).target !== "offscreen"
  ) {
    return false;
  }

  const validated = validateOffscreenMessage(rawMessage);
  if (!validated) {
    const reqId =
      typeof (rawMessage as { requestId?: unknown }).requestId === "string"
        ? (rawMessage as { requestId: string }).requestId
        : createRequestId();
    sendResponse(failResult(reqId, "INVALID_PAYLOAD", "Dữ liệu lệnh offscreen không hợp lệ."));
    return false;
  }

  void handleOffscreenCommand(validated).then((result) => {
    sendResponse(result);
  });

  return true;
});
