import { GAIN_SMOOTH_TIME_CONSTANT_SEC } from "../shared/constants.ts";
import { TabSoundError, toErrorInfo } from "../shared/errors.ts";

export type DomScriptCommand =
  | { op: "apply"; volume: number; muted: boolean; timeConstant: number }
  | { op: "stop" };

export interface DomFrameResult {
  mediaCount: number;
  appliedVolume: number;
  boostLimited: boolean;
}

export interface DomApplySummary {
  mediaCount: number;
  appliedVolume: number;
  boostLimited: boolean;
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
 * Uses native HTMLMediaElement volume/muted for 0-100% (CORS-safe, zero suspend risk)
 * and upgrades to Web Audio GainNode only when >100% and AudioContext is running & CORS-safe.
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
    observer?: MutationObserver;
    audioCtx?: AudioContext;
    desiredVolume: number;
    desiredMuted: boolean;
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
      desiredVolume: command.volume,
      desiredMuted: command.muted,
      timeConstant: command.timeConstant,
    };
    win[GLOBAL_KEY] = state;
  } else {
    state.desiredVolume = command.volume;
    state.desiredMuted = command.muted;
    state.timeConstant = command.timeConstant;
  }

  const effectivePercent = state.desiredMuted ? 0 : state.desiredVolume;
  const elements = collectMediaElements(document);
  let boostLimited = false;

  const applyToElement = async (el: HTMLMediaElement) => {
    if (!state) {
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

    if (mediaCount === 0 && effectivePercent > 0) {
      throw new TabSoundError("DOM_MEDIA_NOT_FOUND");
    }

    return {
      mediaCount,
      appliedVolume: boostLimited && effectivePercent > 100 ? 100 : effectivePercent,
      boostLimited,
    };
  }

  async stop(tabId: number): Promise<void> {
    await this.api.setTabMuted(tabId, false).catch(() => undefined);
    await this.api.executeScript(tabId, runDomVolumeScript, [{ op: "stop" }]).catch(() => undefined);
  }
}
