import { DEFAULT_VOLUME, GAIN_SMOOTH_TIME_CONSTANT_SEC } from "../shared/constants.ts";
import { TabSoundError, toErrorInfo } from "../shared/errors.ts";
import type { PlaybackState } from "../shared/types.ts";

export type DomScriptCommand =
  | { op: "probe" }
  | { op: "apply"; volume: number; muted: boolean; timeConstant: number }
  | { op: "playback"; action: "play" | "pause" }
  | { op: "stop" };

export interface DomFrameResult {
  mediaCount: number;
  controllableCount: number;
  hasPausedByUs: boolean;
  appliedVolume: number;
  boostLimited: boolean;
  playbackState?: PlaybackState;
  playBlocked?: boolean;
}

export interface DomFrameInjectionResult {
  frameId: number;
  result: DomFrameResult;
}

export interface DomProbeSummary {
  mediaCount: number;
  controllableCount: number;
  hasControllableMedia: boolean;
  playbackState?: PlaybackState;
  primaryPausedFrameId?: number;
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
    frameIds?: number[],
  ) => Promise<DomFrameInjectionResult[]>;
  setTabMuted: (tabId: number, muted: boolean) => Promise<void>;
}

function defaultDomAudioApi(): DomAudioApi {
  return {
    executeScript: async (tabId, func, args, frameIds) => {
      const target: chrome.scripting.InjectionTarget =
        frameIds && frameIds.length > 0 ? { tabId, frameIds } : { tabId, allFrames: true };
      const results = await chrome.scripting.executeScript({
        target,
        func,
        args,
      });
      return results
        .filter(
          (r): r is typeof r & { result: DomFrameResult } =>
            typeof r.result === "object" && r.result !== null,
        )
        .map((r) => ({ frameId: r.frameId, result: r.result }));
    },
    setTabMuted: async (tabId, muted) => {
      await chrome.tabs.update(tabId, { muted });
    },
  };
}

/**
 * Self-contained function executed inside target tab frames via chrome.scripting.executeScript.
 * Strictly controls only active or user-paused media elements (never starting unstarted/next videos).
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
    lastActiveElement?: HTMLMediaElement;
    eventsAttached: boolean;
    observer?: MutationObserver;
    audioCtx?: AudioContext;
    desiredVolume: number;
    desiredMuted: boolean;
    hasVolumeOverride: boolean;
    timeConstant: number;
  }

  const win = window as unknown as Record<string, FrameState | undefined>;

  const collectMediaElements = (root: Document | ShadowRoot): HTMLMediaElement[] => {
    const seen = new Set<HTMLMediaElement>();
    const collectInto = (nodeRoot: Document | ShadowRoot) => {
      for (const media of Array.from(
        nodeRoot.querySelectorAll("audio, video"),
      ) as HTMLMediaElement[]) {
        seen.add(media);
      }
      for (const el of Array.from(nodeRoot.querySelectorAll("*"))) {
        if (el.shadowRoot) {
          collectInto(el.shadowRoot);
        }
      }
    };
    collectInto(root);
    return Array.from(seen);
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

  const isVisibleOrAudio = (el: HTMLMediaElement): boolean => {
    if (el.tagName !== "VIDEO") {
      return true;
    }
    if (el.hidden) {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if ((rect.width > 0 || rect.height > 0) && (rect.width < 60 || rect.height < 40)) {
      return false;
    }
    return true;
  };

  const isControllableElement = (el: HTMLMediaElement, st: FrameState): boolean => {
    if (el.ended) {
      return false;
    }
    if (!el.paused && el.readyState >= 1) {
      return true;
    }
    if (st.pausedElements.includes(el) || st.lastActiveElement === el) {
      return true;
    }
    if (el.paused && el.readyState >= 1 && el.currentTime > 0 && isVisibleOrAudio(el)) {
      return true;
    }
    return false;
  };

  const computePlaybackState = (
    elements: HTMLMediaElement[],
    st: FrameState,
  ): PlaybackState | undefined => {
    const playing = elements.some((el) => !el.paused && !el.ended && el.readyState >= 1);
    if (playing) {
      return "playing";
    }
    const hasPausedControllable = elements.some((el) => el.paused && isControllableElement(el, st));
    if (hasPausedControllable) {
      return "paused";
    }
    return undefined;
  };

  const pickSinglePlayTarget = (
    elements: HTMLMediaElement[],
    st: FrameState,
  ): HTMLMediaElement | undefined => {
    // 1. Resume only the last element explicitly paused by TabSound.
    const pausedByUs = st.pausedElements.filter((el) => el.isConnected && el.paused && !el.ended);
    if (pausedByUs.length > 0) {
      return pausedByUs[pausedByUs.length - 1];
    }

    // 2. Resume the most recently active element observed in this frame.
    if (st.lastActiveElement && st.lastActiveElement.isConnected && st.lastActiveElement.paused && !st.lastActiveElement.ended) {
      return st.lastActiveElement;
    }

    // 3. Otherwise pick at most one element that already started playing (currentTime > 0).
    const candidates = elements.filter(
      (el) => el.paused && isControllableElement(el, st),
    );
    if (candidates.length === 0) {
      return undefined;
    }

    candidates.sort((a, b) => {
      const score = (el: HTMLMediaElement): number => {
        let s = 0;
        if (el.currentTime > 0) s += 1000;
        if (!el.muted) s += 200;
        if (el.tagName === "VIDEO") {
          const rect = el.getBoundingClientRect();
          if (rect.bottom > 0 && rect.top < window.innerHeight && rect.width > 0) {
            s += 100;
          }
          s += Math.min(99, (rect.width * rect.height) / 10000);
        }
        return s;
      };
      return score(b) - score(a);
    });

    return candidates[0];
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
    return {
      mediaCount: 0,
      controllableCount: 0,
      hasPausedByUs: false,
      appliedVolume: 100,
      boostLimited: false,
    };
  }

  let state = win[GLOBAL_KEY];
  if (!state) {
    state = {
      entries: new WeakMap<HTMLMediaElement, MediaEntry>(),
      hookedElements: new WeakSet<HTMLMediaElement>(),
      pausedElements: [],
      eventsAttached: false,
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

  if (!state.eventsAttached) {
    state.eventsAttached = true;
    const trackEvent = (evt: Event) => {
      const target = evt.target;
      if (target instanceof HTMLMediaElement && state) {
        state.lastActiveElement = target;
      }
    };
    document.addEventListener("play", trackEvent, true);
    document.addEventListener("pause", trackEvent, true);
  }

  const elements = collectMediaElements(document);

  if (command.op === "probe") {
    const controllable = elements.filter((el) => isControllableElement(el, state));
    return {
      mediaCount: elements.length,
      controllableCount: controllable.length,
      hasPausedByUs: state.pausedElements.some(
        (el) => el.isConnected && el.paused && !el.ended,
      ),
      appliedVolume: state.desiredVolume,
      boostLimited: false,
      playbackState: computePlaybackState(elements, state),
    };
  }

  if (command.op === "playback") {
    if (command.action === "pause") {
      const activeElements = elements.filter((el) => !el.paused && !el.ended && el.readyState >= 1);
      for (const el of activeElements) {
        state.lastActiveElement = el;
        if (!state.pausedElements.includes(el)) {
          state.pausedElements.push(el);
        }
        el.pause();
      }
      const controllable = elements.filter((el) => isControllableElement(el, state));
      return {
        mediaCount: elements.length,
        controllableCount: controllable.length,
        hasPausedByUs: state.pausedElements.some(
          (el) => el.isConnected && el.paused && !el.ended,
        ),
        appliedVolume: state.desiredVolume,
        boostLimited: false,
        playbackState: computePlaybackState(elements, state) ?? "paused",
      };
    }

    // Play / Resume: NEVER start another video if one is already playing!
    const alreadyPlaying = elements.some((el) => !el.paused && !el.ended && el.readyState >= 1);
    let playBlocked = false;

    if (!alreadyPlaying) {
      const target = pickSinglePlayTarget(elements, state);
      if (target) {
        try {
          state.lastActiveElement = target;
          await target.play();
        } catch (error) {
          if (error instanceof Error && error.name === "NotAllowedError") {
            playBlocked = true;
          }
        }
      }
    }

    state.pausedElements = state.pausedElements.filter((el) => el.isConnected && el.paused);
    const controllable = elements.filter((el) => isControllableElement(el, state));

    return {
      mediaCount: elements.length,
      controllableCount: controllable.length,
      hasPausedByUs: state.pausedElements.some(
        (el) => el.isConnected && el.paused && !el.ended,
      ),
      appliedVolume: state.desiredVolume,
      boostLimited: false,
      playbackState: computePlaybackState(elements, state) ?? "paused",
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

  const controllable = elements.filter((el) => isControllableElement(el, state));
  return {
    mediaCount: elements.length,
    controllableCount: controllable.length,
    hasPausedByUs: state.pausedElements.some(
      (el) => el.isConnected && el.paused && !el.ended,
    ),
    appliedVolume: boostLimited && effectivePercent > 100 ? 100 : effectivePercent,
    boostLimited,
    playbackState: computePlaybackState(elements, state),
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

  async probeTab(tabId: number): Promise<DomProbeSummary> {
    let frameResults: DomFrameInjectionResult[];
    try {
      frameResults = await this.api.executeScript(tabId, runDomVolumeScript, [{ op: "probe" }]);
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

    return {
      mediaCount,
      controllableCount,
      hasControllableMedia: controllableCount > 0,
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
    await this.api.setTabMuted(tabId, effectivePercent === 0).catch(() => undefined);

    let frameResults: DomFrameInjectionResult[];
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

    const mediaCount = frameResults.reduce((acc, f) => acc + f.result.mediaCount, 0);
    const boostLimited = frameResults.some((f) => f.result.boostLimited);
    const anyPlaying = frameResults.some((f) => f.result.playbackState === "playing");
    const anyPaused = frameResults.some((f) => f.result.playbackState === "paused");
    const playbackState: PlaybackState | undefined = anyPlaying
      ? "playing"
      : anyPaused
        ? "paused"
        : undefined;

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
        frameResults = await this.api.executeScript(
          tabId,
          runDomVolumeScript,
          [{ op: "playback", action: "play" }],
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
      frameResults = await this.api.executeScript(tabId, runDomVolumeScript, [
        { op: "playback", action: "pause" },
      ]);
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
      .executeScript(tabId, runDomVolumeScript, [{ op: "stop" }])
      .catch(() => undefined);
    void DEFAULT_VOLUME;
  }
}
