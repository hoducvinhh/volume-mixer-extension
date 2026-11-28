import { DEFAULT_VOLUME, GAIN_SMOOTH_TIME_CONSTANT_SEC } from "../shared/constants.ts";
import { TabSoundError, toErrorInfo } from "../shared/errors.ts";
import type { PlaybackState } from "../shared/types.ts";

export type DomScriptCommand =
  | { op: "apply"; volume: number; muted: boolean; timeConstant: number }
  | { op: "playback"; action: "play" | "pause" }
  | { op: "stop" };

export interface DomFrameResult {
  mediaCount: number;
  appliedVolume: number;
  boostLimited: boolean;
  playbackState?: PlaybackState;
  playBlocked?: boolean;
}

export interface DomApplySummary {
  mediaCount: number;
  appliedVolume: number;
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
    func: (command: DomScriptCommand) => Promise<DomFrameResult>,
    args: [DomScriptCommand],
  ) => Promise<DomFrameResult[]>;
  setTabMuted: (tabId: number, muted: boolean) => Promise<void>;
}

function defaultDomAudioApi(): DomAudioApi {
  return {
    executeScript: async (tabId, func, args) => {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func,
        args,
      });
      return results
        .map((r) => r.result)
        .filter((r): r is DomFrameResult => typeof r === "object" && r !== null);
    },
    setTabMuted: async (tabId, muted) => {
      await chrome.tabs.update(tabId, { muted });
    },
  };
}

/**
 * Self-contained function executed inside target tab frames via chrome.scripting.executeScript.
 * Handles both volume/mute adjustments and play/pause media control.
 */
export async function runDomVolumeScript(command: DomScriptCommand): Promise<DomFrameResult> {
  const GLOBAL_KEY = "__tabSoundDomState";

  interface MediaEntry {
    baseVolume: number;
    gainNode?: GainNode;
    audioCtx?: AudioContext;
  }

  interface FrameState {
    entries: WeakMap<HTMLMediaElement, MediaEntry>;
    hookedElements: WeakSet<HTMLMediaElement>;
    pausedElements: HTMLMediaElement[];
    observer?: MutationObserver;
    audioCtx?: AudioContext;
    desiredVolume: number;
    desiredMuted: boolean;
    hasVolumeOverride: boolean;
    timeConstant: number;
  }

  const win = window as unknown as Record<string, FrameState | undefined>;

  const collectMediaElements = (root: Document | ShadowRoot): HTMLMediaElement[] => {
    const found: HTMLMediaElement[] = [];
    const nodes = root.querySelectorAll("*");
    found.push(...(Array.from(root.querySelectorAll("audio, video")) as HTMLMediaElement[]));
    for (const el of nodes) {
      if (el.shadowRoot) {
        found.push(...collectMediaElements(el.shadowRoot));
      }
    }
    return found;
  };

  const isWebAudioSafe = (el: HTMLMediaElement): boolean => {
    if (el.srcObject != null) {
      return true;
    }
    const src = el.currentSrc || el.src || "";
    if (!src || src.startsWith("blob:") || src.startsWith("data:")) {
      return true;
    }
    if (src.startsWith(window.location.origin)) {
      return true;
    }
    return Boolean(el.crossOrigin);
  };

  const computePlaybackState = (elements: HTMLMediaElement[]): PlaybackState | undefined => {
    if (elements.length === 0) {
      return undefined;
    }
    return elements.some((el) => !el.paused && !el.ended) ? "playing" : "paused";
  };

  if (command.op === "stop") {
    const state = win[GLOBAL_KEY];
    if (state) {
      state.observer?.disconnect();
      const elements = collectMediaElements(document);
      for (const el of elements) {
        const entry = state.entries.get(el);
        if (!entry) {
          continue;
        }
        if (entry.gainNode && entry.audioCtx) {
          try {
            entry.gainNode.gain.setTargetAtTime(1, entry.audioCtx.currentTime, state.timeConstant);
          } catch {
            entry.gainNode.gain.value = 1;
          }
          el.muted = false;
        } else {
          el.volume = entry.baseVolume;
          el.muted = false;
        }
      }
      delete win[GLOBAL_KEY];
    }
    return { mediaCount: 0, appliedVolume: 100, boostLimited: false };
  }

  let state = win[GLOBAL_KEY];
  if (!state) {
    state = {
      entries: new WeakMap<HTMLMediaElement, MediaEntry>(),
      hookedElements: new WeakSet<HTMLMediaElement>(),
      pausedElements: [],
      desiredVolume: command.op === "apply" ? command.volume : 100,
      desiredMuted: command.op === "apply" ? command.muted : false,
      hasVolumeOverride: command.op === "apply",
      timeConstant: command.op === "apply" ? command.timeConstant : 0.015,
    };
    win[GLOBAL_KEY] = state;
  } else if (command.op === "apply") {
    state.desiredVolume = command.volume;
    state.desiredMuted = command.muted;
    state.hasVolumeOverride = true;
    state.timeConstant = command.timeConstant;
  }

  const elements = collectMediaElements(document);

  if (command.op === "playback") {
    if (command.action === "pause") {
      const activeElements = elements.filter((el) => !el.paused && !el.ended);
      for (const el of activeElements) {
        if (!state.pausedElements.includes(el)) {
          state.pausedElements.push(el);
        }
        el.pause();
      }
      return {
        mediaCount: elements.length,
        appliedVolume: state.desiredVolume,
        boostLimited: false,
        playbackState: computePlaybackState(elements) ?? "paused",
      };
    }

    // Play / Resume
    const remembered = state.pausedElements.filter(
      (el) => el.isConnected && el.paused && !el.ended,
    );
    let targets = remembered;

    if (targets.length === 0) {
      const withSource = elements.filter(
        (el) =>
          el.paused &&
          !el.ended &&
          (Boolean(el.currentSrc) || Boolean(el.src) || el.srcObject != null || el.readyState >= 1),
      );
      targets = withSource.length > 0 ? withSource : elements.filter((el) => el.paused && !el.ended);
    }

    let playBlocked = false;
    for (const el of targets) {
      try {
        await el.play();
      } catch (error) {
        if (error instanceof Error && error.name === "NotAllowedError") {
          playBlocked = true;
        }
      }
    }

    state.pausedElements = state.pausedElements.filter((el) => el.isConnected && el.paused);

    return {
      mediaCount: elements.length,
      appliedVolume: state.desiredVolume,
      boostLimited: false,
      playbackState: computePlaybackState(elements) ?? "paused",
      playBlocked,
    };
  }

  const effectivePercent = state.desiredMuted ? 0 : state.desiredVolume;
  let boostLimited = false;

  const applyToElement = async (el: HTMLMediaElement) => {
    if (!state || !state.hasVolumeOverride) {
      return;
    }
    let entry = state.entries.get(el);
    if (!entry) {
      entry = { baseVolume: el.volume > 0 ? el.volume : 1 };
      state.entries.set(el, entry);
    }

    if (!state.hookedElements.has(el)) {
      state.hookedElements.add(el);
      el.addEventListener("play", () => {
        void applyToElement(el);
      });
    }

    const percent = state.desiredMuted ? 0 : state.desiredVolume;
    const scalar = percent / 100;

    if (entry.gainNode && entry.audioCtx) {
      el.muted = percent === 0;
      try {
        entry.gainNode.gain.setTargetAtTime(scalar, entry.audioCtx.currentTime, state.timeConstant);
      } catch {
        entry.gainNode.gain.value = scalar;
      }
      return;
    }

    if (percent > 100) {
      if (isWebAudioSafe(el)) {
        try {
          if (!state.audioCtx || state.audioCtx.state === "closed") {
            const Ctx = window.AudioContext;
            state.audioCtx = new Ctx();
          }
          if (state.audioCtx.state === "suspended") {
            await state.audioCtx.resume();
          }
          if (state.audioCtx.state === "running") {
            const source = state.audioCtx.createMediaElementSource(el);
            const gain = state.audioCtx.createGain();
            gain.gain.setValueAtTime(scalar, state.audioCtx.currentTime);
            source.connect(gain);
            gain.connect(state.audioCtx.destination);
            entry.gainNode = gain;
            entry.audioCtx = state.audioCtx;
            el.muted = false;
            return;
          }
        } catch {
          // Fall back safely to native 100% if element cannot bind Web Audio.
        }
      }

      boostLimited = true;
      el.muted = false;
      el.volume = Math.min(1, entry.baseVolume);
      return;
    }

    el.muted = percent === 0;
    el.volume = percent === 0 ? 0 : Math.min(1, Math.max(0, entry.baseVolume * scalar));
  };

  for (const el of elements) {
    await applyToElement(el);
  }

  if (!state.observer && document.documentElement) {
    state.observer = new MutationObserver(() => {
      const latest = collectMediaElements(document);
      for (const el of latest) {
        if (!state?.hookedElements.has(el)) {
          void applyToElement(el);
        }
      }
    });
    state.observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  return {
    mediaCount: elements.length,
    appliedVolume: boostLimited && effectivePercent > 100 ? 100 : effectivePercent,
    boostLimited,
    playbackState: computePlaybackState(elements),
  };
}

export class DomAudioManager {
  private readonly api: DomAudioApi;

  constructor(api?: Partial<DomAudioApi>) {
    const defaults = defaultDomAudioApi();
    this.api = {
      executeScript: api?.executeScript ?? defaults.executeScript,
      setTabMuted: api?.setTabMuted ?? defaults.setTabMuted,
    };
  }

  async applyVolume(
    tabId: number,
    volume: number,
    muted: boolean,
  ): Promise<DomApplySummary> {
    const effectivePercent = muted ? 0 : volume;
    await this.api.setTabMuted(tabId, effectivePercent === 0).catch(() => undefined);

    let frameResults: DomFrameResult[];
    try {
      frameResults = await this.api.executeScript(tabId, runDomVolumeScript, [
        {
          op: "apply",
          volume,
          muted,
          timeConstant: GAIN_SMOOTH_TIME_CONSTANT_SEC,
        },
      ]);
    } catch (error) {
      if (effectivePercent === 0) {
        return { mediaCount: 0, appliedVolume: 0, boostLimited: false };
      }
      const info = toErrorInfo(error, "BACKGROUND_TAB_NEEDS_INVOCATION");
      throw new TabSoundError(info.code, info.message);
    }

    const mediaCount = frameResults.reduce((acc, r) => acc + r.mediaCount, 0);
    const boostLimited = frameResults.some((r) => r.boostLimited);
    const anyPlaying = frameResults.some((r) => r.playbackState === "playing");
    const playbackState: PlaybackState | undefined =
      mediaCount > 0 ? (anyPlaying ? "playing" : "paused") : undefined;

    if (mediaCount === 0 && effectivePercent > 0) {
      throw new TabSoundError("DOM_MEDIA_NOT_FOUND");
    }

    return {
      mediaCount,
      appliedVolume: boostLimited && effectivePercent > 100 ? 100 : effectivePercent,
      boostLimited,
      playbackState,
    };
  }

  async setPlayback(
    tabId: number,
    action: "play" | "pause",
  ): Promise<DomPlaybackSummary> {
    let frameResults: DomFrameResult[];
    try {
      frameResults = await this.api.executeScript(tabId, runDomVolumeScript, [
        { op: "playback", action },
      ]);
    } catch (error) {
      const info = toErrorInfo(error, "BACKGROUND_TAB_NEEDS_INVOCATION");
      throw new TabSoundError(info.code, info.message);
    }

    const mediaCount = frameResults.reduce((acc, r) => acc + r.mediaCount, 0);
    if (mediaCount === 0) {
      throw new TabSoundError(
        "DOM_MEDIA_NOT_FOUND",
        "Không tìm thấy trình phát video/audio trên tab này để tạm dừng hoặc phát.",
      );
    }

    const anyPlaying = frameResults.some((r) => r.playbackState === "playing");
    const anyBlocked = frameResults.some((r) => r.playBlocked);
    if (action === "play" && !anyPlaying && anyBlocked) {
      throw new TabSoundError("PLAYBACK_BLOCKED");
    }

    return {
      mediaCount,
      playbackState: anyPlaying ? "playing" : "paused",
    };
  }

  async stop(tabId: number): Promise<void> {
    await this.api.setTabMuted(tabId, false).catch(() => undefined);
    await this.api
      .executeScript(tabId, runDomVolumeScript, [{ op: "stop" }])
      .catch(() => undefined);
    // Keep DEFAULT_VOLUME import referenced cleanly if needed by future extensions.
    void DEFAULT_VOLUME;
  }
}
