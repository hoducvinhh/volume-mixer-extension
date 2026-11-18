import {
  CONTROLLER_PAGE_PATH,
  CONTROLLER_WINDOW_HEIGHT,
  CONTROLLER_WINDOW_WIDTH,
} from "../shared/constants.ts";
import { createRequestId, type ControllerIncomingMessage } from "../shared/messages.ts";
import type { TabAudioState } from "../shared/types.ts";
import type { SessionStore } from "./session-store.ts";

export interface ControllerWindowApi {
  getWindow: (windowId: number) => Promise<chrome.windows.Window>;
  createWindow: (createData: chrome.windows.CreateData) => Promise<chrome.windows.Window | undefined>;
  updateWindow: (
    windowId: number,
    updateInfo: chrome.windows.UpdateInfo,
  ) => Promise<chrome.windows.Window>;
  removeWindow: (windowId: number) => Promise<void>;
  getURL: (path: string) => string;
  sendMessage: (message: ControllerIncomingMessage) => Promise<unknown>;
}

function defaultWindowApi(): ControllerWindowApi {
  return {
    getWindow: (windowId) => chrome.windows.get(windowId),
    createWindow: (createData) => chrome.windows.create(createData),
    updateWindow: (windowId, updateInfo) => chrome.windows.update(windowId, updateInfo),
    removeWindow: (windowId) => chrome.windows.remove(windowId),
    getURL: (path) => chrome.runtime.getURL(path),
    sendMessage: (message) => chrome.runtime.sendMessage(message),
  };
}

export class ControllerWindowManager {
  private readonly sessionStore: SessionStore;
  private readonly api: ControllerWindowApi;
  private openingPromise: Promise<void> | null = null;
}
