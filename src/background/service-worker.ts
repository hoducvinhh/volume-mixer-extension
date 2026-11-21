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
