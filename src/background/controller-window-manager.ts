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

  constructor(sessionStore: SessionStore, api?: Partial<ControllerWindowApi>) {
    this.sessionStore = sessionStore;
    const defaults = defaultWindowApi();
    this.api = {
      getWindow: api?.getWindow ?? defaults.getWindow,
      createWindow: api?.createWindow ?? defaults.createWindow,
      updateWindow: api?.updateWindow ?? defaults.updateWindow,
      removeWindow: api?.removeWindow ?? defaults.removeWindow,
      getURL: api?.getURL ?? defaults.getURL,
      sendMessage: api?.sendMessage ?? defaults.sendMessage,
    };
  }

  async openOrFocusForTab(tabId: number, state: TabAudioState): Promise<void> {
    await this.sessionStore.setSelectedTabId(tabId);

    if (this.openingPromise) {
      await this.openingPromise;
    }

    const work = async () => {
      const existingWindowId = await this.sessionStore.getControllerWindowId();
      if (existingWindowId !== null) {
        try {
          await this.api.getWindow(existingWindowId);
          await this.sendToController({
            target: "controller",
            type: "SELECT_TAB",
            requestId: createRequestId(),
            tabId,
            state,
          });
          await this.api.updateWindow(existingWindowId, { focused: true });
          return;
        } catch {
          await this.sessionStore.setControllerWindowId(null);
        }
      }

      const created = await this.api.createWindow({
        url: this.api.getURL(`${CONTROLLER_PAGE_PATH}?tabId=${tabId}`),
        type: "popup",
        width: CONTROLLER_WINDOW_WIDTH,
        height: CONTROLLER_WINDOW_HEIGHT,
        focused: true,
      });

      await this.sessionStore.setControllerWindowId(created?.id ?? null);
    };

    const currentPromise = work();
    this.openingPromise = currentPromise.finally(() => {
      if (this.openingPromise === currentPromise) {
        this.openingPromise = null;
      }
    });
    await currentPromise;
  }

  async pushStateUpdate(state: TabAudioState): Promise<void> {
    await this.sendToController({
      target: "controller",
      type: "TAB_STATE_UPDATED",
      requestId: createRequestId(),
      state,
    });
  }

  async closeIfShowingTab(tabId: number): Promise<void> {
    const selectedTabId = await this.sessionStore.getSelectedTabId();
    if (selectedTabId !== tabId) {
      return;
    }

    await this.sessionStore.setSelectedTabId(null);
    const windowId = await this.sessionStore.getControllerWindowId();
    if (windowId === null) {
      return;
    }

    await this.sessionStore.setControllerWindowId(null);
    try {
      await this.api.removeWindow(windowId);
    } catch {
      // Window may have already been closed by the user.
    }
  }

  private async sendToController(message: ControllerIncomingMessage): Promise<void> {
    try {
      await this.api.sendMessage(message);
    } catch {
      // Controller page might not be mounted yet or might be closed.
    }
  }
}
