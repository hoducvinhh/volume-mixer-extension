import { DEFAULT_VOLUME } from "../shared/constants.ts";
import { getErrorInfo, toErrorInfo } from "../shared/errors.ts";
import {
  createRequestId,
  failResult,
  okResult,
  type CommandResult,
  type ServiceWorkerIncomingMessage,
} from "../shared/messages.ts";
import type { CaptureStatus, PipelineStatusInfo, TabAudioState } from "../shared/types.ts";
import { isSupportedTabUrl } from "../shared/validators.ts";
import { canTransitionStatus } from "../shared/volume.ts";
import type { ControllerWindowManager } from "./controller-window-manager.ts";
import type { OffscreenManager } from "./offscreen-manager.ts";
import type { SessionStore } from "./session-store.ts";

export interface CaptureTabApi {
  getMediaStreamId: (options: { targetTabId: number }) => Promise<string>;
  getTab: (tabId: number) => Promise<chrome.tabs.Tab>;
}

function defaultCaptureTabApi(): CaptureTabApi {
  return {
    getMediaStreamId: (options) =>
      new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId(options, (streamId) => {
          const lastErr = chrome.runtime.lastError;
          if (lastErr) {
            reject(new Error(lastErr.message));
            return;
          }
          if (!streamId) {
            reject(new Error("Empty media stream ID returned by tabCapture."));
            return;
          }
          resolve(streamId);
        });
      }),
    getTab: (tabId) => chrome.tabs.get(tabId),
  };
}

export class CaptureManager {
  private readonly sessionStore: SessionStore;
  private readonly offscreen: OffscreenManager;
  private readonly controllerWindow: ControllerWindowManager;
  private readonly tabApi: CaptureTabApi;
  private readonly startingTabs = new Set<number>();
  private readonly cancelledDuringStart = new Set<number>();
}
