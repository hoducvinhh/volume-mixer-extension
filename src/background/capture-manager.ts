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
import {
  applyMuteTransition,
  applyResetTransition,
  applyVolumeTransition,
  canTransitionStatus,
} from "../shared/volume.ts";
import type { DomAudioManager } from "./dom-audio-manager.ts";
import type { OffscreenManager } from "./offscreen-manager.ts";
import type { SessionStore } from "./session-store.ts";

export class CaptureManager {
  private readonly sessionStore: SessionStore;
  private readonly offscreen: OffscreenManager;
  private readonly domAudio: DomAudioManager;
  private readonly notifyPopup: (message: ControllerIncomingMessage) => Promise<void>;
  private readonly startingTabs = new Set<number>();
  private readonly cancelledDuringStart = new Set<number>();

  constructor(params: {
    sessionStore: SessionStore;
    offscreen: OffscreenManager;
    domAudio: DomAudioManager;
    notifyPopup?: (message: ControllerIncomingMessage) => Promise<void>;
  }) {
    this.sessionStore = params.sessionStore;
    this.offscreen = params.offscreen;
    this.domAudio = params.domAudio;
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
      controlMode: "tabCapture",
      boostLimited: false,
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

  private async getAllLiveTabStates(
    probeTabIds?: number[],
  ): Promise<Record<string, TabAudioState>> {
    const stored = await this.sessionStore.getAllTabStates();
    const livePipelines = await this.offscreen.getPipelineStatus();
    const liveByTab = new Map(livePipelines.map((p) => [p.tabId, p]));
    const nextStates: Record<string, TabAudioState> = {};

    for (const [key, state] of Object.entries(stored)) {
      const live = liveByTab.get(state.tabId);
      if (live) {
        nextStates[key] = this.mergePipelineIntoState(state, state.tabId, live);
        liveByTab.delete(state.tabId);
      } else if (state.controlMode === "dom" && (state.status === "ACTIVE" || state.status === "MUTED")) {
        nextStates[key] = state;
      } else if (state.status === "NOT_ENABLED" && state.playbackState !== undefined) {
        nextStates[key] = state;
      } else if (state.status === "ERROR") {
        nextStates[key] = state;
      }
    }

    for (const [tabId, live] of liveByTab.entries()) {
      nextStates[String(tabId)] = this.mergePipelineIntoState(undefined, tabId, live);
    }

    await this.sessionStore.replaceAllTabStates(nextStates);

    if (probeTabIds && probeTabIds.length > 0) {
      const probes = await Promise.all(
        probeTabIds.map(async (tabId) => [tabId, await this.domAudio.probeTab(tabId)] as const),
      );
      const responseStates: Record<string, TabAudioState> = { ...nextStates };
      for (const [tabId, probe] of probes) {
        const key = String(tabId);
        const existing = responseStates[key];
        if (existing) {
          const syncedFromPlatform = this.reconcilePlatformProbe(existing, probe);
          responseStates[key] = syncedFromPlatform;
        } else if (probe.hasControllableMedia) {
          const vol = probe.platformMuted ? 0 : (probe.platformVolume ?? DEFAULT_VOLUME);
          const lastNonZero =
            probe.platformVolume && probe.platformVolume > 0
              ? probe.platformVolume
              : DEFAULT_VOLUME;
          responseStates[key] = this.buildState(
            { tabId },
            {
              status: "NOT_ENABLED",
              volume: vol,
              isMuted: Boolean(probe.platformMuted || vol === 0),
              lastNonZeroVolume: lastNonZero,
              hasControllableMedia: true,
              playbackState: probe.playbackState,
            },
          );
        }
      }
      return responseStates;
    }

    return nextStates;
  }

  private reconcilePlatformProbe(
    existing: TabAudioState,
    probe: Awaited<ReturnType<DomAudioManager["probeTab"]>>,
  ): TabAudioState {
    if (probe.platformVolume === undefined) {
      return {
        ...existing,
        hasControllableMedia: probe.hasControllableMedia || existing.hasControllableMedia,
        playbackState: probe.playbackState ?? existing.playbackState,
      };
    }

    const platformMuted = Boolean(probe.platformMuted);
    const platformVol = probe.platformVolume;

    // Keep >100% boost if platform itself is still unmuted at 100%.
    if (existing.volume > 100 && !platformMuted && platformVol === 100) {
      return {
        ...existing,
        hasControllableMedia: probe.hasControllableMedia || existing.hasControllableMedia,
        playbackState: probe.playbackState ?? existing.playbackState,
      };
    }

    const effectiveVol = platformMuted ? 0 : platformVol;
    const isMuted = platformMuted || effectiveVol === 0;
    const lastNonZero = platformVol > 0 ? platformVol : existing.lastNonZeroVolume;
    const nextStatus: CaptureStatus =
      existing.status === "ACTIVE" || existing.status === "MUTED"
        ? isMuted
          ? "MUTED"
          : "ACTIVE"
        : existing.status;

    return {
      ...existing,
      volume: effectiveVol,
      isMuted,
      lastNonZeroVolume: lastNonZero,
      status: nextStatus,
      hasControllableMedia: probe.hasControllableMedia || existing.hasControllableMedia,
      playbackState: probe.playbackState ?? existing.playbackState,
    };
  }

  private async getLiveTabState(tab: TabMetadata): Promise<TabAudioState | null> {
    const live = await this.offscreen.getPipelineStatus(tab.tabId);
    const existing = await this.sessionStore.getTabState(tab.tabId);

    if (live) {
      const synced = this.mergePipelineIntoState(existing, tab.tabId, live, tab);
      await this.sessionStore.upsertTabState(synced);
      return synced;
    }

    if (
      existing &&
      existing.controlMode === "dom" &&
      (existing.status === "ACTIVE" || existing.status === "MUTED")
    ) {
      return existing;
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
      const startingState = this.buildState(tab, {
        status: "STARTING",
        controlMode: "tabCapture",
      });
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

  async reapplyDomStateIfManaged(tabId: number): Promise<void> {
    const existing = await this.sessionStore.getTabState(tabId);
    if (
      !existing ||
      existing.controlMode !== "dom" ||
      (existing.status !== "ACTIVE" && existing.status !== "MUTED")
    ) {
      return;
    }

    try {
      await this.domAudio.applyVolume(tabId, existing.volume, existing.isMuted);
    } catch {
      // Tab may still be loading elements; ignore transient errors.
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

  async handleMessage(
    message: ServiceWorkerIncomingMessage,
    senderTabId?: number,
  ): Promise<CommandResult> {
    switch (message.type) {
      case "GET_ALL_TAB_STATES": {
        const allStates = await this.getAllLiveTabStates(message.probeTabIds);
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
      case "RESET_VOLUME": {
        return this.handleVolumeOrMuteCommand(message);
      }

      case "SET_PLAYBACK": {
        return this.handlePlaybackCommand(message);
      }

      case "RESUME_AUDIO_CONTEXT": {
        return this.forwardPipelineCommand(message);
      }

      case "STOP_CAPTURE": {
        const existing = await this.sessionStore.getTabState(message.tabId);
        const hasLiveOffscreen = await this.offscreen.getPipelineStatus(message.tabId);

        if (hasLiveOffscreen) {
          const result = await this.offscreen.sendCommand<{ stopped: boolean }>({
            target: "offscreen",
            type: "STOP_CAPTURE",
            requestId: message.requestId,
            tabId: message.tabId,
          });
          if (!result.ok) {
            return result;
          }
        } else {
          await this.domAudio.stop(message.tabId);
        }

        const stoppedState: TabAudioState = {
          tabId: message.tabId,
          title: existing?.title,
          url: existing?.url,
          faviconUrl: existing?.faviconUrl,
          volume: DEFAULT_VOLUME,
          isMuted: false,
          lastNonZeroVolume: DEFAULT_VOLUME,
          status: "NOT_ENABLED",
          hasControllableMedia: existing?.hasControllableMedia,
          playbackState: existing?.playbackState,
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
        if (
          existing &&
          existing.controlMode !== "dom" &&
          (existing.status === "ACTIVE" || existing.status === "MUTED")
        ) {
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

      case "PAGE_MEDIA_SYNC": {
        if (senderTabId === undefined || senderTabId < 0) {
          return failResult(message.requestId, "INVALID_PAYLOAD", "Missing sender tabId.");
        }
        return this.handlePageMediaSync(message.requestId, senderTabId, message);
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

  private async handleVolumeOrMuteCommand(
    message: Extract<
      ServiceWorkerIncomingMessage,
      { type: "SET_VOLUME" | "SET_MUTE" | "RESET_VOLUME" }
    >,
  ): Promise<CommandResult> {
    const liveOffscreen = await this.offscreen.getPipelineStatus(message.tabId);
    if (liveOffscreen) {
      return this.forwardPipelineCommand(message);
    }

    const existing = await this.sessionStore.getTabState(message.tabId);
    const currentVolumeFields = {
      volume: existing?.volume ?? DEFAULT_VOLUME,
      isMuted: existing?.isMuted ?? false,
      lastNonZeroVolume: existing?.lastNonZeroVolume ?? DEFAULT_VOLUME,
    };

    const nextFields =
      message.type === "SET_VOLUME"
        ? applyVolumeTransition(currentVolumeFields, message.volume)
        : message.type === "SET_MUTE"
          ? applyMuteTransition(currentVolumeFields, message.muted)
          : applyResetTransition();

    try {
      const summary = await this.domAudio.applyVolume(
        message.tabId,
        nextFields.volume,
        nextFields.isMuted,
      );

      const effectiveVolume =
        summary.boostLimited && nextFields.volume > 100
          ? summary.appliedVolume
          : nextFields.volume;

      const updatedState: TabAudioState = {
        tabId: message.tabId,
        title: message.tab?.title ?? existing?.title,
        url: message.tab?.url ?? existing?.url,
        faviconUrl: message.tab?.faviconUrl ?? existing?.faviconUrl,
        volume: effectiveVolume,
        isMuted: nextFields.isMuted,
        lastNonZeroVolume:
          effectiveVolume > 0 ? effectiveVolume : nextFields.lastNonZeroVolume,
        status: nextFields.isMuted || effectiveVolume === 0 ? "MUTED" : "ACTIVE",
        controlMode: "dom",
        playbackState: summary.playbackState ?? existing?.playbackState,
        hasControllableMedia: summary.mediaCount > 0 || existing?.hasControllableMedia,
        boostLimited: summary.boostLimited,
        hasAudioTrack: summary.mediaCount > 0,
        startedAt: existing?.startedAt ?? Date.now(),
        updatedAt: Date.now(),
        errorCode: undefined,
        errorMessage: undefined,
      };

      await this.sessionStore.upsertTabState(updatedState);
      await this.pushStateUpdate(updatedState);
      return okResult(message.requestId, updatedState);
    } catch (error) {
      const info = toErrorInfo(error, "DOM_MEDIA_NOT_FOUND");
      const errorState = this.buildState(
        message.tab ?? { tabId: message.tabId, title: existing?.title, url: existing?.url },
        {
          status: "ERROR",
          controlMode: "dom",
          startedAt: existing?.startedAt ?? Date.now(),
          errorCode: info.code,
          errorMessage: info.message,
        },
      );
      await this.sessionStore.upsertTabState(errorState);
      await this.pushStateUpdate(errorState);
      return failResult(message.requestId, info.code, info.message);
    }
  }

  private async handlePageMediaSync(
    requestId: string,
    tabId: number,
    message: Extract<ServiceWorkerIncomingMessage, { type: "PAGE_MEDIA_SYNC" }>,
  ): Promise<CommandResult> {
    const existing = await this.sessionStore.getTabState(tabId);
    if (!message.isMuted) {
      await this.domAudio.syncTabMuteFlag(tabId, false);
    }

    // If tabCapture was active and user changed platform slider directly, keep offscreen gain at 1.0 (100%) to prevent double scaling.
    const liveOffscreen = await this.offscreen.getPipelineStatus(tabId);
    if (liveOffscreen && liveOffscreen.volume !== 100) {
      await this.offscreen.sendCommand({
        target: "offscreen",
        type: "RESET_VOLUME",
        requestId: createRequestId(),
        tabId,
      });
    }

    const isMuted = message.isMuted || message.volume === 0;
    const lastNonZero =
      message.rawVolume > 0
        ? message.rawVolume
        : (existing?.lastNonZeroVolume ?? DEFAULT_VOLUME);

    const nextStatus: CaptureStatus =
      existing && (existing.status === "ACTIVE" || existing.status === "MUTED")
        ? isMuted
          ? "MUTED"
          : "ACTIVE"
        : isMuted
          ? "MUTED"
          : "ACTIVE";

    const updatedState: TabAudioState = {
      tabId,
      title: existing?.title,
      url: existing?.url,
      faviconUrl: existing?.faviconUrl,
      volume: isMuted ? 0 : message.volume,
      isMuted,
      lastNonZeroVolume: lastNonZero,
      status: nextStatus,
      controlMode: liveOffscreen ? "tabCapture" : "dom",
      playbackState: message.playbackState ?? existing?.playbackState,
      hasControllableMedia: message.hasControllableMedia || existing?.hasControllableMedia,
      boostLimited: false,
      startedAt: existing?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
    };

    await this.sessionStore.upsertTabState(updatedState);
    await this.pushStateUpdate(updatedState);
    return okResult(requestId, updatedState);
  }

  private async handlePlaybackCommand(
    message: Extract<ServiceWorkerIncomingMessage, { type: "SET_PLAYBACK" }>,
  ): Promise<CommandResult> {
    const existing = await this.sessionStore.getTabState(message.tabId);
    try {
      const summary = await this.domAudio.setPlayback(message.tabId, message.action);
      const nextState: TabAudioState = existing
        ? {
            ...existing,
            title: message.tab?.title ?? existing.title,
            url: message.tab?.url ?? existing.url,
            faviconUrl: message.tab?.faviconUrl ?? existing.faviconUrl,
            playbackState: summary.playbackState,
            hasControllableMedia: true,
            updatedAt: Date.now(),
          }
        : this.buildState(message.tab ?? { tabId: message.tabId }, {
            status: "NOT_ENABLED",
            playbackState: summary.playbackState,
            hasControllableMedia: true,
          });

      await this.sessionStore.upsertTabState(nextState);
      await this.pushStateUpdate(nextState);
      return okResult(message.requestId, nextState);
    } catch (error) {
      const info = toErrorInfo(error, "DOM_MEDIA_NOT_FOUND");
      const errorState = this.buildState(
        message.tab ?? { tabId: message.tabId, title: existing?.title, url: existing?.url },
        {
          status: existing && (existing.status === "ACTIVE" || existing.status === "MUTED") ? existing.status : "ERROR",
          volume: existing?.volume ?? DEFAULT_VOLUME,
          isMuted: existing?.isMuted ?? false,
          lastNonZeroVolume: existing?.lastNonZeroVolume ?? DEFAULT_VOLUME,
          controlMode: existing?.controlMode,
          playbackState: existing?.playbackState,
          startedAt: existing?.startedAt ?? Date.now(),
          errorCode: info.code,
          errorMessage: info.message,
        },
      );
      if (errorState.status === "ERROR") {
        await this.sessionStore.upsertTabState(errorState);
        await this.pushStateUpdate(errorState);
      }
      return failResult(message.requestId, info.code, info.message);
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
