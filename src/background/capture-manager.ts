import { DEFAULT_VOLUME } from "../shared/constants.ts";
import { getErrorInfo, toErrorInfo } from "../shared/errors.ts";
import {
  createRequestId,
  failResult,
  okResult,
  type CommandResult,
  type ControllerIncomingMessage,
  type ServiceWorkerIncomingMessage,
} from "../shared/messages.ts";
import type {
  CaptureStatus,
  PipelineStatusInfo,
  TabAudioState,
  TabMetadata,
} from "../shared/types.ts";
import { canTransitionStatus } from "../shared/volume.ts";
import type { OffscreenManager } from "./offscreen-manager.ts";
import type { SessionStore } from "./session-store.ts";

export class CaptureManager {
  private readonly sessionStore: SessionStore;
  private readonly offscreen: OffscreenManager;
  private readonly notifyPopup: (message: ControllerIncomingMessage) => Promise<void>;
  private readonly startingTabs = new Set<number>();
  private readonly cancelledDuringStart = new Set<number>();

  constructor(params: {
    sessionStore: SessionStore;
    offscreen: OffscreenManager;
    notifyPopup?: (message: ControllerIncomingMessage) => Promise<void>;
  }) {
    this.sessionStore = params.sessionStore;
    this.offscreen = params.offscreen;
    this.notifyPopup =
      params.notifyPopup ??
      (async (message) => {
        try {
          await chrome.runtime.sendMessage(message);
        } catch {
          // Popup may be closed; state persists in session storage.
        }
      });
  }

  private buildState(
    tab: TabMetadata,
    overrides: Partial<TabAudioState> & { status: CaptureStatus },
  ): TabAudioState {
    const now = Date.now();
    return {
      tabId: tab.tabId,
      title: tab.title,
      url: tab.url,
      faviconUrl: tab.faviconUrl,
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
    tabMeta?: Partial<TabMetadata>,
  ): TabAudioState {
    const now = Date.now();
    const targetStatus: CaptureStatus = pipeline.status;
    if (existing && !canTransitionStatus(existing.status, targetStatus)) {
      // Starting transitions move through STARTING before ACTIVE/MUTED.
    }
    return {
      tabId,
      title: tabMeta?.title ?? existing?.title,
      url: tabMeta?.url ?? existing?.url,
      faviconUrl: tabMeta?.faviconUrl ?? existing?.faviconUrl,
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

  async pushStateUpdate(state: TabAudioState): Promise<void> {
    await this.notifyPopup({
      target: "controller",
      type: "TAB_STATE_UPDATED",
      requestId: createRequestId(),
      state,
    });
  }

  private async getAllLiveTabStates(): Promise<Record<string, TabAudioState>> {
    const stored = await this.sessionStore.getAllTabStates();
    const livePipelines = await this.offscreen.getPipelineStatus();
    const liveByTab = new Map(livePipelines.map((p) => [p.tabId, p]));
    const nextStates: Record<string, TabAudioState> = {};

    for (const [key, state] of Object.entries(stored)) {
      const live = liveByTab.get(state.tabId);
      if (live) {
        nextStates[key] = this.mergePipelineIntoState(state, state.tabId, live);
        liveByTab.delete(state.tabId);
      } else if (state.status === "ERROR") {
        nextStates[key] = state;
      }
    }

    for (const [tabId, live] of liveByTab.entries()) {
      nextStates[String(tabId)] = this.mergePipelineIntoState(undefined, tabId, live);
    }

    await this.sessionStore.replaceAllTabStates(nextStates);
    return nextStates;
  }

  private async getLiveTabState(tab: TabMetadata): Promise<TabAudioState | null> {
    const live = await this.offscreen.getPipelineStatus(tab.tabId);
    const existing = await this.sessionStore.getTabState(tab.tabId);

    if (live) {
      const synced = this.mergePipelineIntoState(existing, tab.tabId, live, tab);
      await this.sessionStore.upsertTabState(synced);
      return synced;
    }

    if (existing && (existing.status === "ACTIVE" || existing.status === "MUTED")) {
      await this.sessionStore.deleteTabState(tab.tabId);
    }

    return null;
  }

  private async startCaptureFromPopup(
    requestId: string,
    tab: TabMetadata,
    streamId: string,
  ): Promise<CommandResult<TabAudioState>> {
    const tabId = tab.tabId;

    // Reuse existing live pipeline if already active.
    const existingLive = await this.getLiveTabState(tab);
    if (existingLive) {
      return okResult(requestId, existingLive);
    }

    if (this.startingTabs.has(tabId)) {
      const existing = await this.sessionStore.getTabState(tabId);
      if (existing) {
        return okResult(requestId, existing);
      }
    }

    this.startingTabs.add(tabId);
    this.cancelledDuringStart.delete(tabId);

    try {
      const startingState = this.buildState(tab, { status: "STARTING" });
      await this.sessionStore.upsertTabState(startingState);

      try {
        await this.offscreen.ensureDocument();
      } catch (error) {
        const info = toErrorInfo(error, "OFFSCREEN_CREATE_FAILED");
        const errorState = this.buildState(tab, {
          status: "ERROR",
          startedAt: startingState.startedAt,
          errorCode: info.code,
          errorMessage: info.message,
        });
        await this.sessionStore.upsertTabState(errorState);
        await this.pushStateUpdate(errorState);
        return failResult(requestId, info.code, info.message);
      }

      const startResult = await this.offscreen.sendCommand<PipelineStatusInfo>({
        target: "offscreen",
        type: "START_CAPTURE",
        requestId: createRequestId(),
        tabId,
        streamId,
        initialVolume: DEFAULT_VOLUME,
      });

      if (this.cancelledDuringStart.has(tabId)) {
        await this.offscreen.sendCommand({
          target: "offscreen",
          type: "STOP_CAPTURE",
          requestId: createRequestId(),
          tabId,
        });
        await this.sessionStore.deleteTabState(tabId);
        await this.offscreen.closeIfIdle();
        return failResult(requestId, "STREAM_ENDED", "Tab đã đóng trong lúc khởi tạo.");
      }

      if (!startResult.ok) {
        const errorState = this.buildState(tab, {
          status: "ERROR",
          startedAt: startingState.startedAt,
          errorCode: startResult.errorCode,
          errorMessage: startResult.message,
        });
        await this.sessionStore.upsertTabState(errorState);
        await this.pushStateUpdate(errorState);
        await this.offscreen.closeIfIdle();
        return failResult(requestId, startResult.errorCode, startResult.message);
      }

      const activeState = this.mergePipelineIntoState(startingState, tabId, startResult.data, tab);
      await this.sessionStore.upsertTabState(activeState);
      await this.pushStateUpdate(activeState);
      return okResult(requestId, activeState);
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
    await this.offscreen.closeIfIdle();
  }

  async handleMessage(message: ServiceWorkerIncomingMessage): Promise<CommandResult> {
    switch (message.type) {
      case "GET_ALL_TAB_STATES": {
        const allStates = await this.getAllLiveTabStates();
        return okResult(message.requestId, allStates);
      }

      case "GET_TAB_STATE": {
        const liveState = await this.getLiveTabState(message.tab);
        return okResult(message.requestId, liveState);
      }

      case "START_POPUP_CAPTURE": {
        return this.startCaptureFromPopup(message.requestId, message.tab, message.streamId);
      }

      case "SET_VOLUME":
      case "SET_MUTE":
      case "RESET_VOLUME":
      case "RESUME_AUDIO_CONTEXT": {
        return this.forwardPipelineCommand(message);
      }

      case "STOP_CAPTURE": {
        const result = (await this.offscreen.hasOffscreenDocument())
          ? await this.offscreen.sendCommand<{ stopped: boolean }>({
            target: "offscreen",
            type: "STOP_CAPTURE",
            requestId: message.requestId,
            tabId: message.tabId,
          })
          : okResult(message.requestId, { stopped: true });

        if (!result.ok) {
          return result;
        }

        const existing = await this.sessionStore.getTabState(message.tabId);
        const stoppedState: TabAudioState = {
          tabId: message.tabId,
          title: existing?.title,
          url: existing?.url,
          faviconUrl: existing?.faviconUrl,
          volume: DEFAULT_VOLUME,
          isMuted: false,
          lastNonZeroVolume: DEFAULT_VOLUME,
          status: "NOT_ENABLED",
          startedAt: existing?.startedAt ?? Date.now(),
          updatedAt: Date.now(),
          errorCode: undefined,
          errorMessage: undefined,
        };
        await this.sessionStore.deleteTabState(message.tabId);
        await this.pushStateUpdate(stoppedState);
        await this.offscreen.closeIfIdle();
        return okResult(message.requestId, stoppedState);
      }

      case "PIPELINE_ENDED": {
        const existing = await this.sessionStore.getTabState(message.tabId);
        if (existing && (existing.status === "ACTIVE" || existing.status === "MUTED")) {
          const info = getErrorInfo("STREAM_ENDED");
          const errorState: TabAudioState = {
            ...existing,
            status: "ERROR",
            updatedAt: Date.now(),
            errorCode: info.code,
            errorMessage: info.message,
          };
          await this.sessionStore.upsertTabState(errorState);
          await this.pushStateUpdate(errorState);
        }
        await this.offscreen.closeIfIdle();
        return okResult(message.requestId, { acknowledged: true });
      }

      case "CAPTURE_STARTED": {
        const existing = await this.sessionStore.getTabState(message.pipeline.tabId);
        const synced = this.mergePipelineIntoState(
          existing,
          message.pipeline.tabId,
          message.pipeline,
        );
        await this.sessionStore.upsertTabState(synced);
        await this.pushStateUpdate(synced);
        return okResult(message.requestId, synced);
      }

      case "CAPTURE_FAILED": {
        const existing = await this.sessionStore.getTabState(message.tabId);
        if (existing) {
          const errorState: TabAudioState = {
            ...existing,
            status: "ERROR",
            updatedAt: Date.now(),
            errorCode: message.errorCode,
            errorMessage: message.message,
          };
          await this.sessionStore.upsertTabState(errorState);
          await this.pushStateUpdate(errorState);
        }
        await this.offscreen.closeIfIdle();
        return okResult(message.requestId, { acknowledged: true });
      }
    }
  }

  private async forwardPipelineCommand(
    message: Extract<
      ServiceWorkerIncomingMessage,
      { type: "SET_VOLUME" | "SET_MUTE" | "RESET_VOLUME" | "RESUME_AUDIO_CONTEXT" }
    >,
  ): Promise<CommandResult> {
    if (!(await this.offscreen.hasOffscreenDocument())) {
      const info = getErrorInfo("PIPELINE_NOT_FOUND");
      await this.markPipelineMissing(message.tabId);
      return failResult(message.requestId, info.code, info.message);
    }

    const offscreenCommand =
      message.type === "SET_VOLUME"
        ? {
          target: "offscreen" as const,
          type: "SET_VOLUME" as const,
          requestId: message.requestId,
          tabId: message.tabId,
          volume: message.volume,
        }
        : message.type === "SET_MUTE"
          ? {
            target: "offscreen" as const,
            type: "SET_MUTE" as const,
            requestId: message.requestId,
            tabId: message.tabId,
            muted: message.muted,
          }
          : message.type === "RESET_VOLUME"
            ? {
              target: "offscreen" as const,
              type: "RESET_VOLUME" as const,
              requestId: message.requestId,
              tabId: message.tabId,
            }
            : {
              target: "offscreen" as const,
              type: "RESUME_AUDIO_CONTEXT" as const,
              requestId: message.requestId,
              tabId: message.tabId,
            };

    const result = await this.offscreen.sendCommand<PipelineStatusInfo>(offscreenCommand);
    if (!result.ok) {
      if (result.errorCode === "PIPELINE_NOT_FOUND") {
        await this.markPipelineMissing(message.tabId);
      }
      return result;
    }

    const existing = await this.sessionStore.getTabState(message.tabId);
    const updatedState = this.mergePipelineIntoState(existing, message.tabId, result.data);
    await this.sessionStore.upsertTabState(updatedState);
    await this.pushStateUpdate(updatedState);
    return okResult(message.requestId, updatedState);
  }

  private async markPipelineMissing(tabId: number): Promise<void> {
    const existing = await this.sessionStore.getTabState(tabId);
    if (!existing) {
      return;
    }
    const info = getErrorInfo("STREAM_ENDED");
    const errorState: TabAudioState = {
      ...existing,
      status: "ERROR",
      updatedAt: Date.now(),
      errorCode: info.code,
      errorMessage: info.message,
    };
    await this.sessionStore.upsertTabState(errorState);
    await this.pushStateUpdate(errorState);
  }
}
