import {
  runPageBridgeCommand,
  type PageBridgeCommand,
  type PageBridgeResult,
} from "../content/page-bridge.ts";
import { GAIN_SMOOTH_TIME_CONSTANT_SEC } from "../shared/constants.ts";
import { TabSoundError, toErrorInfo } from "../shared/errors.ts";
import type { PlaybackState } from "../shared/types.ts";

export type { PageBridgeCommand as DomScriptCommand, PageBridgeResult as DomFrameResult };
export { runPageBridgeCommand as runDomVolumeScript };

export interface DomFrameInjectionResult {
  frameId: number;
  result: PageBridgeResult;
}

export interface DomProbeSummary {
  mediaCount: number;
  controllableCount: number;
  hasControllableMedia: boolean;
  platformVolume?: number;
  platformMuted?: boolean;
  playbackState?: PlaybackState;
  primaryPausedFrameId?: number;
}

export interface DomApplySummary {
  mediaCount: number;
  appliedVolume: number;
  platformVolume?: number;
  platformMuted?: boolean;
  boostLimited: boolean;
  playbackState?: PlaybackState;
}

export interface DomPlaybackSummary {
  mediaCount: number;
  playbackState: PlaybackState;
}

export interface DomAudioApi {
  executeScript: (
    tabId: number,
    func: (command: PageBridgeCommand) => Promise<PageBridgeResult>,
    args: [PageBridgeCommand],
    frameIds?: number[],
  ) => Promise<DomFrameInjectionResult[]>;
  ensureIsolatedRelay?: (tabId: number) => Promise<void>;
  setTabMuted: (tabId: number, muted: boolean) => Promise<void>;
}

function defaultDomAudioApi(): DomAudioApi {
  return {
    executeScript: async (tabId, func, args, frameIds) => {
      const target: chrome.scripting.InjectionTarget =
        frameIds && frameIds.length > 0 ? { tabId, frameIds } : { tabId, allFrames: true };
      const results = await chrome.scripting.executeScript({
        target,
        world: "MAIN",
        func,
        args,
      });
      return results
        .filter(
          (r): r is typeof r & { result: PageBridgeResult } =>
            typeof r.result === "object" && r.result !== null,
        )
        .map((r) => ({ frameId: r.frameId, result: r.result }));
    },
    ensureIsolatedRelay: async (tabId) => {
      await chrome.scripting
        .executeScript({
          target: { tabId, allFrames: true },
          world: "ISOLATED",
          files: ["content-isolated.js"],
        })
        .catch(() => undefined);
    },
    setTabMuted: async (tabId, muted) => {
      await chrome.tabs.update(tabId, { muted });
    },
  };
}

const PROBE_TIMEOUT_MS = 450;
const COMMAND_TIMEOUT_MS = 1800;
const TOP_FRAME_FALLBACK_TIMEOUT_MS = 800;
const TIMEOUT_SENTINEL = Symbol("timeout");

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs);
      }),
    ]);
    if (res === TIMEOUT_SENTINEL) {
      return { timedOut: true };
    }
    return res;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class DomAudioManager {
  private readonly api: DomAudioApi;

  constructor(api?: Partial<DomAudioApi>) {
    const defaults = defaultDomAudioApi();
    this.api = {
      executeScript: api?.executeScript ?? defaults.executeScript,
      ensureIsolatedRelay:
        api?.ensureIsolatedRelay ??
        (api?.executeScript ? async () => undefined : defaults.ensureIsolatedRelay),
      setTabMuted: api?.setTabMuted ?? defaults.setTabMuted,
    };
  }

  private async ensureRelayBounded(tabId: number): Promise<void> {
    if (!this.api.ensureIsolatedRelay) {
      return;
    }
    await raceWithTimeout(
      this.api.ensureIsolatedRelay(tabId).catch(() => undefined),
      PROBE_TIMEOUT_MS,
    );
  }

  private async executeCommandBounded(
    tabId: number,
    command: PageBridgeCommand,
    timeoutMs: number,
    frameIds?: number[],
  ): Promise<DomFrameInjectionResult[]> {
    const firstAttempt = await raceWithTimeout(
      this.api.executeScript(tabId, runPageBridgeCommand, [command], frameIds),
      timeoutMs,
    );
    if (!firstAttempt.timedOut) {
      return firstAttempt.value;
    }

    // In Edge, a sleeping/blocked sub-iframe can hang allFrames execution; retry on top frame [0].
    if (!frameIds || frameIds.length === 0) {
      const topFrameAttempt = await raceWithTimeout(
        this.api.executeScript(tabId, runPageBridgeCommand, [command], [0]),
        TOP_FRAME_FALLBACK_TIMEOUT_MS,
      );
      if (!topFrameAttempt.timedOut) {
        return topFrameAttempt.value;
      }
    }

    return [];
  }

  async probeTab(tabId: number): Promise<DomProbeSummary> {
    let frameResults: DomFrameInjectionResult[];
    try {
      const [, probeFrames] = await Promise.all([
        this.ensureRelayBounded(tabId),
        this.executeCommandBounded(tabId, { op: "probe" }, PROBE_TIMEOUT_MS),
      ]);
      frameResults = probeFrames;
    } catch {
      return {
        mediaCount: 0,
        controllableCount: 0,
        hasControllableMedia: false,
      };
    }

    const mediaCount = frameResults.reduce((acc, f) => acc + f.result.mediaCount, 0);
    const controllableCount = frameResults.reduce((acc, f) => acc + f.result.controllableCount, 0);
    const anyPlaying = frameResults.some((f) => f.result.playbackState === "playing");
    const anyPausedControllable = frameResults.some(
      (f) => f.result.playbackState === "paused" && f.result.controllableCount > 0,
    );

    const pausedByUsFrame = frameResults.find((f) => f.result.hasPausedByUs);
    const pausedControllableFrame = frameResults.find(
      (f) => f.result.controllableCount > 0 && f.result.playbackState === "paused",
    );
    const primaryFrame =
      frameResults.find((f) => f.result.playbackState === "playing") ??
      pausedControllableFrame ??
      frameResults.find((f) => f.result.platformVolume !== undefined);

    return {
      mediaCount,
      controllableCount,
      hasControllableMedia: controllableCount > 0,
      platformVolume: primaryFrame?.result.platformVolume,
      platformMuted: primaryFrame?.result.platformMuted,
      playbackState: anyPlaying ? "playing" : anyPausedControllable ? "paused" : undefined,
      primaryPausedFrameId: pausedByUsFrame?.frameId ?? pausedControllableFrame?.frameId,
    };
  }

  async applyVolume(
    tabId: number,
    volume: number,
    muted: boolean,
  ): Promise<DomApplySummary> {
    const effectivePercent = muted ? 0 : volume;
    void this.ensureRelayBounded(tabId);

    let frameResults: DomFrameInjectionResult[];
    try {
      frameResults = await this.executeCommandBounded(
        tabId,
        {
          op: "apply",
          volume,
          muted,
          timeConstant: GAIN_SMOOTH_TIME_CONSTANT_SEC,
        },
        COMMAND_TIMEOUT_MS,
      );
    } catch (error) {
      if (effectivePercent === 0) {
        await this.api.setTabMuted(tabId, true).catch(() => undefined);
        return { mediaCount: 0, appliedVolume: 0, boostLimited: false };
      }
      const info = toErrorInfo(error, "BACKGROUND_TAB_NEEDS_INVOCATION");
      throw new TabSoundError(info.code, info.message);
    }

    const mediaCount = frameResults.reduce((acc, f) => acc + f.result.mediaCount, 0);
    const boostLimited = frameResults.some((f) => f.result.boostLimited);
    const anyPlaying = frameResults.some((f) => f.result.playbackState === "playing");
    const anyPaused = frameResults.some((f) => f.result.playbackState === "paused");
    const playbackState: PlaybackState | undefined = anyPlaying
      ? "playing"
      : anyPaused
        ? "paused"
        : undefined;

    if (mediaCount === 0) {
      if (effectivePercent === 0) {
        await this.api.setTabMuted(tabId, true).catch(() => undefined);
        return { mediaCount: 0, appliedVolume: 0, boostLimited: false };
      }
      await this.api.setTabMuted(tabId, false).catch(() => undefined);
      throw new TabSoundError("DOM_MEDIA_NOT_FOUND");
    }

    // Clear tab-level mute when DOM media exists so platform unmute button works freely.
    await this.api.setTabMuted(tabId, false).catch(() => undefined);

    const primaryFrame =
      frameResults.find((f) => f.result.playbackState === "playing") ??
      frameResults.find((f) => f.result.platformVolume !== undefined);

    return {
      mediaCount,
      appliedVolume: boostLimited && effectivePercent > 100 ? 100 : effectivePercent,
      platformVolume: primaryFrame?.result.platformVolume,
      platformMuted: primaryFrame?.result.platformMuted,
      boostLimited,
      playbackState,
    };
  }

  async syncTabMuteFlag(tabId: number, muted: boolean): Promise<void> {
    await this.api.setTabMuted(tabId, muted).catch(() => undefined);
  }

  async setPlayback(
    tabId: number,
    action: "play" | "pause",
  ): Promise<DomPlaybackSummary> {
    void this.ensureRelayBounded(tabId);

    if (action === "play") {
      const probe = await this.probeTab(tabId);
      if (probe.playbackState === "playing") {
        return { mediaCount: probe.mediaCount, playbackState: "playing" };
      }
      if (probe.primaryPausedFrameId === undefined) {
        throw new TabSoundError("DOM_MEDIA_NOT_FOUND");
      }

      let frameResults: DomFrameInjectionResult[];
      try {
        frameResults = await this.executeCommandBounded(
          tabId,
          { op: "playback", action: "play" },
          COMMAND_TIMEOUT_MS,
          [probe.primaryPausedFrameId],
        );
      } catch (error) {
        const info = toErrorInfo(error, "BACKGROUND_TAB_NEEDS_INVOCATION");
        throw new TabSoundError(info.code, info.message);
      }

      const anyPlaying = frameResults.some((f) => f.result.playbackState === "playing");
      const anyBlocked = frameResults.some((f) => f.result.playBlocked);
      if (!anyPlaying && anyBlocked) {
        throw new TabSoundError("PLAYBACK_BLOCKED");
      }

      return {
        mediaCount: probe.mediaCount,
        playbackState: anyPlaying ? "playing" : "paused",
      };
    }

    let frameResults: DomFrameInjectionResult[];
    try {
      frameResults = await this.executeCommandBounded(
        tabId,
        { op: "playback", action: "pause" },
        COMMAND_TIMEOUT_MS,
      );
    } catch (error) {
      const info = toErrorInfo(error, "BACKGROUND_TAB_NEEDS_INVOCATION");
      throw new TabSoundError(info.code, info.message);
    }

    const mediaCount = frameResults.reduce((acc, f) => acc + f.result.mediaCount, 0);
    if (mediaCount === 0) {
      throw new TabSoundError("DOM_MEDIA_NOT_FOUND");
    }

    const anyPlaying = frameResults.some((f) => f.result.playbackState === "playing");
    return {
      mediaCount,
      playbackState: anyPlaying ? "playing" : "paused",
    };
  }

  async stop(tabId: number): Promise<void> {
    await this.api.setTabMuted(tabId, false).catch(() => undefined);
    await this.api
      .executeScript(tabId, runPageBridgeCommand, [{ op: "stop" }])
      .catch(() => undefined);
  }
}
