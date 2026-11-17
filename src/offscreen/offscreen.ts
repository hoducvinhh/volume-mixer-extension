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

