import { getErrorInfo } from "../shared/errors.ts";
import { createRequestId } from "../shared/messages.ts";
import type { TabAudioState } from "../shared/types.ts";
import { isSupportedTabUrl } from "../shared/validators.ts";
import type { CaptureManager } from "./capture-manager.ts";
import type { OffscreenManager } from "./offscreen-manager.ts";
import type { SessionStore } from "./session-store.ts";

export interface LifecycleDependencies {
  sessionStore: SessionStore;
  offscreen: OffscreenManager;
  captureManager: CaptureManager;
}

export async function injectContentBridgesIntoOpenTabs(): Promise<void> {
  if (!chrome.scripting?.executeScript) {
    return;
  }

  let tabs: chrome.tabs.Tab[];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }

  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined || tab.id < 0 || tab.discarded) {
        return;
      }
      const url = tab.url ?? tab.pendingUrl;
      if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
        return;
      }
      if (!isSupportedTabUrl(url, tab.incognito).supported) {
        return;
      }

      await Promise.all([
        chrome.scripting
          .executeScript({
            target: { tabId: tab.id, allFrames: true },
            world: "ISOLATED",
            files: ["content-isolated.js"],
          })
          .catch(() => undefined),
        chrome.scripting
          .executeScript({
            target: { tabId: tab.id, allFrames: true },
            world: "MAIN",
            files: ["content-main.js"],
          })
          .catch(() => undefined),
      ]);
    }),
  );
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
        controlMode: "tabCapture",
        hasAudioTrack: live.hasAudioTrack,
        updatedAt: Date.now(),
        errorCode: undefined,
        errorMessage: undefined,
      };
    } else if (
      state.controlMode === "dom" &&
      (state.status === "ACTIVE" || state.status === "MUTED")
    ) {
      nextStates[key] = state;
    } else if (state.status === "NOT_ENABLED" && state.playbackState !== undefined) {
      nextStates[key] = state;
    } else if (state.status === "ACTIVE" || state.status === "MUTED" || state.status === "STARTING") {
      continue;
    } else {
      nextStates[key] = state;
    }
  }

  await sessionStore.replaceAllTabStates(nextStates);
}

export function registerTabLifecycleListeners(deps: LifecycleDependencies): void {
  const { sessionStore, offscreen, captureManager } = deps;

  chrome.tabs.onRemoved.addListener((tabId) => {
    void captureManager.handleTabRemoved(tabId);
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (
      changeInfo.title === undefined &&
      changeInfo.favIconUrl === undefined &&
      changeInfo.url === undefined &&
      changeInfo.audible === undefined &&
      changeInfo.status !== "complete"
    ) {
      return;
    }

    void (async () => {
      const existing = await sessionStore.getTabState(tabId);
      if (!existing) {
        return;
      }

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
          await sessionStore.deleteTabState(tabId);
          await captureManager.pushStateUpdate(unsupported);
          await offscreen.closeIfIdle();
          return;
        }
      }

      const updated: TabAudioState = {
        ...existing,
        title: tab.title ?? existing.title,
        url: tab.url ?? existing.url,
        faviconUrl: tab.favIconUrl ?? existing.faviconUrl,
        playbackState: changeInfo.audible === true ? "playing" : existing.playbackState,
        updatedAt: Date.now(),
      };
      await sessionStore.upsertTabState(updated);
      await captureManager.pushStateUpdate(updated);

      if (changeInfo.status === "complete" && !tab.discarded && existing.controlMode === "dom") {
        await captureManager.reapplyDomStateIfManaged(tabId);
      }
    })();
  });

  chrome.tabCapture.onStatusChanged.addListener((info) => {
    if (info.status !== "stopped" && info.status !== "error") {
      return;
    }

    void (async () => {
      const existing = await sessionStore.getTabState(info.tabId);
      if (
        !existing ||
        existing.controlMode === "dom" ||
        (existing.status !== "ACTIVE" && existing.status !== "MUTED")
      ) {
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
      await captureManager.pushStateUpdate(updated);
      await offscreen.closeIfIdle();
    })();
  });
}
