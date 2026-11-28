import { toErrorInfo } from "../shared/errors.ts";
import { createRequestId, failResult } from "../shared/messages.ts";
import { validateServiceWorkerMessage } from "../shared/validators.ts";
import { CaptureManager } from "./capture-manager.ts";
import { DomAudioManager } from "./dom-audio-manager.ts";
import { OffscreenManager } from "./offscreen-manager.ts";
import { SessionStore } from "./session-store.ts";
import {
  injectContentBridgesIntoOpenTabs,
  reconcileSessionOnStartup,
  registerTabLifecycleListeners,
} from "./tab-lifecycle.ts";

const sessionStore = new SessionStore();
const offscreen = new OffscreenManager();
const domAudio = new DomAudioManager();
const captureManager = new CaptureManager({
  sessionStore,
  offscreen,
  domAudio,
});

const lifecycleDeps = {
  sessionStore,
  offscreen,
  captureManager,
};

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  if (
    typeof rawMessage !== "object" ||
    rawMessage === null ||
    (rawMessage as { target?: unknown }).target !== "service-worker"
  ) {
    return false;
  }

  const validated = validateServiceWorkerMessage(rawMessage);
  if (!validated) {
    const reqId =
      typeof (rawMessage as { requestId?: unknown }).requestId === "string"
        ? (rawMessage as { requestId: string }).requestId
        : createRequestId();
    sendResponse(failResult(reqId, "INVALID_PAYLOAD", "Dữ liệu yêu cầu không hợp lệ."));
    return false;
  }

  void captureManager
    .handleMessage(validated, sender.tab?.id)
    .then((result) => {
      sendResponse(result);
    })
    .catch((error) => {
      const info = toErrorInfo(error, "UNKNOWN_ERROR");
      sendResponse(failResult(validated.requestId, info.code, info.message));
    });

  return true;
});

registerTabLifecycleListeners(lifecycleDeps);

chrome.runtime.onStartup.addListener(() => {
  void reconcileSessionOnStartup(lifecycleDeps);
});

chrome.runtime.onInstalled.addListener(() => {
  void reconcileSessionOnStartup(lifecycleDeps);
  void injectContentBridgesIntoOpenTabs();
});

// Reconcile immediately when service worker wakes up after Chrome/Edge suspension.
void reconcileSessionOnStartup(lifecycleDeps);
