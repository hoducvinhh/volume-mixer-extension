import { createRequestId, failResult } from "../shared/messages.ts";
import { validateServiceWorkerMessage } from "../shared/validators.ts";
import { CaptureManager } from "./capture-manager.ts";
import { ControllerWindowManager } from "./controller-window-manager.ts";
import { OffscreenManager } from "./offscreen-manager.ts";
import { SessionStore } from "./session-store.ts";
import { reconcileSessionOnStartup, registerTabLifecycleListeners } from "./tab-lifecycle.ts";

const sessionStore = new SessionStore();
const offscreen = new OffscreenManager();
const controllerWindow = new ControllerWindowManager(sessionStore);
const captureManager = new CaptureManager({
  sessionStore,
  offscreen,
  controllerWindow,
});

const lifecycleDeps = {
  sessionStore,
  offscreen,
  controllerWindow,
  captureManager,
};

chrome.action.onClicked.addListener((tab) => {
  void captureManager.handleActionClick(tab);
});

chrome.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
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

  void captureManager.handleMessage(validated).then((result) => {
    sendResponse(result);
  });

  return true;
});

registerTabLifecycleListeners(lifecycleDeps);

chrome.runtime.onStartup.addListener(() => {
  void reconcileSessionOnStartup(lifecycleDeps);
});

chrome.runtime.onInstalled.addListener(() => {
  void reconcileSessionOnStartup(lifecycleDeps);
});

// Reconcile immediately when service worker wakes up after Chrome suspension.
void reconcileSessionOnStartup(lifecycleDeps);
