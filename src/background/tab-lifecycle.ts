import { getErrorInfo } from "../shared/errors.ts";
import { createRequestId } from "../shared/messages.ts";
import type { TabAudioState } from "../shared/types.ts";
import { isSupportedTabUrl } from "../shared/validators.ts";
import type { CaptureManager } from "./capture-manager.ts";
import type { ControllerWindowManager } from "./controller-window-manager.ts";
import type { OffscreenManager } from "./offscreen-manager.ts";
import type { SessionStore } from "./session-store.ts";

export interface LifecycleDependencies {
  sessionStore: SessionStore;
  offscreen: OffscreenManager;
  controllerWindow: ControllerWindowManager;
  captureManager: CaptureManager;
}

export async function reconcileSessionOnStartup(deps: LifecycleDependencies): Promise<void> {
  const { sessionStore, offscreen } = deps;
  const storedStates = await sessionStore.getAllTabStates();
  const entries = Object.entries(storedStates);
  if (entries.length === 0) {
    return;
  }

  const livePipelines = await offscreen.getPipelineStatus();
  const liveByTab = new Map(livePipelines.map((p) => [p.tabId, p]));
  const nextStates: Record<string, TabAudioState> = {};

  for (const [key, state] of entries) {
    const live = liveByTab.get(state.tabId);
    if (live) {
      nextStates[key] = {
        ...state,
        volume: live.volume,
        isMuted: live.isMuted,
        lastNonZeroVolume: live.lastNonZeroVolume,
        status: live.status,
        hasAudioTrack: live.hasAudioTrack,
        updatedAt: Date.now(),
        errorCode: undefined,
        errorMessage: undefined,
      };
    } else if (state.status === "ACTIVE" || state.status === "MUTED" || state.status === "STARTING") {
      // Stale session after browser restart or extension reload: prune dead runtime state (E-09).
      continue;
    } else {
      nextStates[key] = state;
    }
  }

  await sessionStore.replaceAllTabStates(nextStates);
}

export function registerTabLifecycleListeners(deps: LifecycleDependencies): void {
  const { sessionStore, offscreen, controllerWindow, captureManager } = deps;

  chrome.tabs.onRemoved.addListener((tabId) => {
    void captureManager.handleTabRemoved(tabId);
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (
      changeInfo.title === undefined &&
      changeInfo.favIconUrl === undefined &&
      changeInfo.url === undefined
    ) {
      return;
    }

    void (async () => {
      const existing = await sessionStore.getTabState(tabId);
      if (!existing) {
        return;
      }

      // If tab navigated to an unsupported URL while managed, stop capture and notify UI.
      if (changeInfo.url !== undefined) {
        const urlCheck = isSupportedTabUrl(changeInfo.url, tab.incognito);
        if (!urlCheck.supported) {
          if (await offscreen.hasOffscreenDocument()) {
            await offscreen.sendCommand({
              target: "offscreen",
              type: "STOP_CAPTURE",
              requestId: createRequestId(),
              tabId,
            });
          }
          const info = getErrorInfo(urlCheck.reason ?? "UNSUPPORTED_URL");
          const unsupported: TabAudioState = {
            ...existing,
            title: tab.title ?? existing.title,
            url: changeInfo.url,
            faviconUrl: tab.favIconUrl ?? existing.faviconUrl,
            status: "UNSUPPORTED",
            updatedAt: Date.now(),
            errorCode: info.code,
            errorMessage: info.message,
          };
          await sessionStore.upsertTabState(unsupported);
          await controllerWindow.pushStateUpdate(unsupported);
          await offscreen.closeIfIdle();
          return;
        }
      }

      const updated: TabAudioState = {
        ...existing,
        title: tab.title ?? existing.title,
        url: tab.url ?? existing.url,
        faviconUrl: tab.favIconUrl ?? existing.faviconUrl,
        updatedAt: Date.now(),
      };
      await sessionStore.upsertTabState(updated);
      await controllerWindow.pushStateUpdate(updated);
    })();
  });

  chrome.windows.onRemoved.addListener((windowId) => {
    void (async () => {
      const storedId = await sessionStore.getControllerWindowId();
      if (storedId === windowId) {
        await sessionStore.setControllerWindowId(null);
      }
    })();
  });

  chrome.tabCapture.onStatusChanged.addListener((info) => {
    if (info.status !== "stopped" && info.status !== "error") {
      return;
    }

    void (async () => {
      const existing = await sessionStore.getTabState(info.tabId);
      if (!existing || (existing.status !== "ACTIVE" && existing.status !== "MUTED")) {
        return;
      }

      const live = await offscreen.getPipelineStatus(info.tabId);
      if (live) {
        return;
      }

      const err = getErrorInfo("STREAM_ENDED");
      const updated: TabAudioState = {
        ...existing,
        status: "ERROR",
        updatedAt: Date.now(),
        errorCode: err.code,
        errorMessage: err.message,
      };
      await sessionStore.upsertTabState(updated);
      await controllerWindow.pushStateUpdate(updated);
      await offscreen.closeIfIdle();
    })();
  });
}
