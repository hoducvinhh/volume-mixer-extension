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

  constructor(params: {
    sessionStore: SessionStore;
    offscreen: OffscreenManager;
    controllerWindow: ControllerWindowManager;
    tabApi?: Partial<CaptureTabApi>;
  }) {
    this.sessionStore = params.sessionStore;
    this.offscreen = params.offscreen;
    this.controllerWindow = params.controllerWindow;
    const defaults = defaultCaptureTabApi();
    this.tabApi = {
      getMediaStreamId: params.tabApi?.getMediaStreamId ?? defaults.getMediaStreamId,
      getTab: params.tabApi?.getTab ?? defaults.getTab,
    };
  }

  private buildState(
    tab: { id: number; title?: string; url?: string; favIconUrl?: string },
    overrides: Partial<TabAudioState> & { status: CaptureStatus },
  ): TabAudioState {
    const now = Date.now();
    return {
      tabId: tab.id,
      title: tab.title,
      url: tab.url,
      faviconUrl: tab.favIconUrl,
      volume: DEFAULT_VOLUME,
      isMuted: false,
      lastNonZeroVolume: DEFAULT_VOLUME,
      startedAt: now,
      updatedAt: now,
      ...overrides,
    };
  }

  private mergePipelineIntoState(
    existing: TabAudioState | undefined,
    tabId: number,
    pipeline: PipelineStatusInfo,
    tabMeta?: { title?: string; url?: string; favIconUrl?: string },
  ): TabAudioState {
    const now = Date.now();
    const targetStatus: CaptureStatus = pipeline.status;
    if (existing && !canTransitionStatus(existing.status, targetStatus)) {
      // Starting transition should already have moved through STARTING before ACTIVE.
    }
    return {
      tabId,
      title: tabMeta?.title ?? existing?.title,
      url: tabMeta?.url ?? existing?.url,
      faviconUrl: tabMeta?.favIconUrl ?? existing?.faviconUrl,
      volume: pipeline.volume,
      isMuted: pipeline.isMuted,
      lastNonZeroVolume: pipeline.lastNonZeroVolume,
      status: targetStatus,
      hasAudioTrack: pipeline.hasAudioTrack,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      errorCode: undefined,
      errorMessage: undefined,
    };
  }

  async handleActionClick(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined || tab.id < 0) {
      return;
    }
    const tabId = tab.id;

    // 1. Reject unsupported or incognito URLs before touching capture APIs.
    const urlCheck = isSupportedTabUrl(tab.url, tab.incognito);
    if (!urlCheck.supported) {
      const reason = urlCheck.reason ?? "UNSUPPORTED_URL";
      const info = getErrorInfo(reason);
      const unsupportedState = this.buildState(
        { id: tabId, title: tab.title, url: tab.url, favIconUrl: tab.favIconUrl },
        {
          status: "UNSUPPORTED",
          errorCode: info.code,
          errorMessage: info.message,
        },
      );
      await this.sessionStore.upsertTabState(unsupportedState);
      await this.controllerWindow.openOrFocusForTab(tabId, unsupportedState);
      return;
    }

    // 2. If this tab already has a live pipeline in offscreen, just open/select controller.
    const livePipeline = await this.offscreen.getPipelineStatus(tabId);
    if (livePipeline) {
      const existing = await this.sessionStore.getTabState(tabId);
      const synced = this.mergePipelineIntoState(existing, tabId, livePipeline, {
        title: tab.title,
        url: tab.url,
        favIconUrl: tab.favIconUrl,
      });
      await this.sessionStore.upsertTabState(synced);
      await this.controllerWindow.openOrFocusForTab(tabId, synced);
      return;
    }

    // 3. Prevent duplicate concurrent initialization on rapid double-clicks.
    if (this.startingTabs.has(tabId)) {
      const existing = await this.sessionStore.getTabState(tabId);
      if (existing) {
        await this.controllerWindow.openOrFocusForTab(tabId, existing);
      }
      return;
    }

    await this.initiateCaptureForTab({
      id: tabId,
      title: tab.title,
      url: tab.url,
      favIconUrl: tab.favIconUrl,
    });
  }

  private async initiateCaptureForTab(tab: {
    id: number;
    title?: string;
    url?: string;
    favIconUrl?: string;
  }): Promise<void> {
    const tabId = tab.id;
    this.startingTabs.add(tabId);
    this.cancelledDuringStart.delete(tabId);

    try {
      // Acquire streamId immediately inside user gesture BEFORE creating/focusing windows.
      let streamId: string;
      try {
        streamId = await this.tabApi.getMediaStreamId({ targetTabId: tabId });
      } catch (error) {
        const info = toErrorInfo(error, "STREAM_ID_FAILED");
        const errorState = this.buildState(tab, {
          status: "ERROR",
          errorCode: info.code,
          errorMessage: info.message,
        });
        await this.sessionStore.upsertTabState(errorState);
        await this.controllerWindow.openOrFocusForTab(tabId, errorState);
        return;
      }

      const startingState = this.buildState(tab, { status: "STARTING" });
      await this.sessionStore.upsertTabState(startingState);

      // Open controller with STARTING status while offscreen document initializes.
      const openPromise = this.controllerWindow.openOrFocusForTab(tabId, startingState);

      try {
        await this.offscreen.ensureDocument();
      } catch (error) {
        await openPromise;
        const info = toErrorInfo(error, "OFFSCREEN_CREATE_FAILED");
        const errorState = this.buildState(tab, {
          status: "ERROR",
          startedAt: startingState.startedAt,
          errorCode: info.code,
          errorMessage: info.message,
        });
        await this.sessionStore.upsertTabState(errorState);
        await this.controllerWindow.pushStateUpdate(errorState);
        return;
      }

      const startResult = await this.offscreen.sendCommand<PipelineStatusInfo>({
        target: "offscreen",
        type: "START_CAPTURE",
        requestId: createRequestId(),
        tabId,
        streamId,
        initialVolume: DEFAULT_VOLUME,
      });

      await openPromise;

      // If tab closed while capture was starting, clean up immediately without surfacing error.
      if (this.cancelledDuringStart.has(tabId)) {
        await this.offscreen.sendCommand({
          target: "offscreen",
          type: "STOP_CAPTURE",
          requestId: createRequestId(),
          tabId,
        });
        await this.sessionStore.deleteTabState(tabId);
        await this.offscreen.closeIfIdle();
        return;
      }

      if (!startResult.ok) {
        const errorState = this.buildState(tab, {
          status: "ERROR",
          startedAt: startingState.startedAt,
          errorCode: startResult.errorCode,
          errorMessage: startResult.message,
        });
        await this.sessionStore.upsertTabState(errorState);
        await this.controllerWindow.pushStateUpdate(errorState);
        await this.offscreen.closeIfIdle();
        return;
      }

      const activeState = this.mergePipelineIntoState(startingState, tabId, startResult.data);
      await this.sessionStore.upsertTabState(activeState);
      await this.controllerWindow.pushStateUpdate(activeState);
    } finally {
      this.startingTabs.delete(tabId);
      this.cancelledDuringStart.delete(tabId);
    }
  }

  async handleTabRemoved(tabId: number): Promise<void> {
    if (this.startingTabs.has(tabId)) {
      this.cancelledDuringStart.add(tabId);
    }

    if (await this.offscreen.hasOffscreenDocument()) {
      await this.offscreen.sendCommand({
        target: "offscreen",
        type: "STOP_CAPTURE",
        requestId: createRequestId(),
        tabId,
      });
    }

    await this.sessionStore.deleteTabState(tabId);
    await this.controllerWindow.closeIfShowingTab(tabId);
    await this.offscreen.closeIfIdle();
  }

  async handleMessage(message: ServiceWorkerIncomingMessage): Promise<CommandResult> {
    switch (message.type) {
      case "GET_CONTROLLER_STATE": {
        const targetTabId = message.tabId ?? (await this.sessionStore.getSelectedTabId());
        if (targetTabId === null || targetTabId === undefined) {
          return okResult(message.requestId, null);
        }

        const stored = await this.sessionStore.getTabState(targetTabId);
        if (!stored) {
          return okResult(message.requestId, null);
        }

        if (stored.status === "ACTIVE" || stored.status === "MUTED") {
          const live = await this.offscreen.getPipelineStatus(targetTabId);
          if (live) {
            const synced = this.mergePipelineIntoState(stored, targetTabId, live);
            await this.sessionStore.upsertTabState(synced);
            return okResult(message.requestId, synced);
          }
          const info = getErrorInfo("STREAM_ENDED");
          const endedState: TabAudioState = {
            ...stored,
            status: "ERROR",
            updatedAt: Date.now(),
            errorCode: info.code,
            errorMessage: info.message,
          };
          await this.sessionStore.upsertTabState(endedState);
          return okResult(message.requestId, endedState);
        }

        return okResult(message.requestId, stored);
      }

      case "SET_VOLUME":
      case "SET_MUTE":
      case "RESET_VOLUME":
      case "RESUME_AUDIO_CONTEXT": {
        return this.forwardPipelineCommand(message);
      }
    }
  }
}
