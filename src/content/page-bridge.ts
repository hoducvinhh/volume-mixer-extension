import type { PlaybackState } from "../shared/types.ts";

export type PageBridgeCommand =
  | { op: "attach" }
  | { op: "probe" }
  | { op: "apply"; volume: number; muted: boolean; timeConstant: number }
  | { op: "playback"; action: "play" | "pause" }
  | { op: "stop" };

export interface PageBridgeResult {
  mediaCount: number;
  controllableCount: number;
  hasPausedByUs: boolean;
  appliedVolume: number;
  platformVolume?: number;
  platformMuted?: boolean;
  boostLimited: boolean;
  playbackState?: PlaybackState;
  playBlocked?: boolean;
}

/**
 * Self-contained MAIN-world media & player bridge.
 * Must NOT reference any non-type outer imports so it serializes cleanly via chrome.scripting.executeScript.
 */
export async function runPageBridgeCommand(command: PageBridgeCommand): Promise<PageBridgeResult> {
  const GLOBAL_KEY = "__tabSoundPageBridge";
  const SYNC_EVENT = "tabsound:sync-to-ext";

  interface YouTubePlayerElement extends HTMLElement {
    getVolume?: () => number;
    setVolume?: (volume: number) => void;
    isMuted?: () => boolean;
    mute?: () => void;
    unMute?: () => void;
    addEventListener: HTMLElement["addEventListener"];
  }

  interface MediaEntry {
    gainNode?: GainNode;
    audioCtx?: AudioContext;
  }

  interface BridgeState {
    entries: WeakMap<HTMLMediaElement, MediaEntry>;
    hookedElements: WeakSet<HTMLMediaElement>;
    hookedYtPlayers: WeakSet<HTMLElement>;
    pausedElements: HTMLMediaElement[];
    lastActiveElement?: HTMLMediaElement;
    eventsAttached: boolean;
    observer?: MutationObserver;
    audioCtx?: AudioContext;
    desiredVolume: number;
    desiredMuted: boolean;
    hasVolumeOverride: boolean;
    timeConstant: number;
    suppressUntil: number;
    lastProgrammaticVolume?: number;
    lastProgrammaticMuted?: boolean;
    syncTimer?: number;
  }

  const win = window as unknown as Record<string, BridgeState | undefined>;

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

  const getYouTubePlayer = (): YouTubePlayerElement | null => {
    const candidates = [
      document.getElementById("movie_player"),
      document.getElementById("shorts-player"),
      document.querySelector(".html5-video-player"),
    ];
    for (const candidate of candidates) {
      const yt = candidate as YouTubePlayerElement | null;
      if (yt && typeof yt.getVolume === "function" && typeof yt.setVolume === "function") {
        return yt;
      }
    }
    return null;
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

  const isControllableElement = (el: HTMLMediaElement, st: BridgeState): boolean => {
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

  const pickPrimaryElement = (
    elements: HTMLMediaElement[],
    st: BridgeState,
  ): HTMLMediaElement | undefined => {
    const playing = elements.find((el) => !el.paused && !el.ended && el.readyState >= 1);
    if (playing) {
      return playing;
    }
    if (st.lastActiveElement && st.lastActiveElement.isConnected && !st.lastActiveElement.ended) {
      return st.lastActiveElement;
    }
    const controllable = elements.filter((el) => isControllableElement(el, st));
    if (controllable.length > 0) {
      return controllable[0];
    }
    return elements.find((el) => isVisibleOrAudio(el)) ?? elements[0];
  };

  const readPlatformSnapshot = (elements: HTMLMediaElement[], st: BridgeState) => {
    const yt = getYouTubePlayer();
    if (yt && typeof yt.getVolume === "function") {
      const vol = Math.max(0, Math.min(100, Math.round(yt.getVolume())));
      const muted = typeof yt.isMuted === "function" ? Boolean(yt.isMuted()) : false;
      return { platformVolume: vol, platformMuted: muted };
    }

    const primary = pickPrimaryElement(elements, st);
    if (primary) {
      const vol = Math.max(0, Math.min(100, Math.round(primary.volume * 100)));
      const muted = Boolean(primary.muted);
      return { platformVolume: vol, platformMuted: muted };
    }

    return { platformVolume: undefined, platformMuted: undefined };
  };

  const computePlaybackState = (
    elements: HTMLMediaElement[],
    st: BridgeState,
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

  const syncCustomRangeSliders = (el: HTMLMediaElement, percent0to100: number, muted: boolean) => {
    const container =
      el.closest('[role="region"], [data-pagelet], .player, .video-player, form') ??
      el.parentElement?.parentElement;
    if (!container) {
      return;
    }

    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;

    const sliders = Array.from(container.querySelectorAll('input[type="range"]')) as HTMLInputElement[];
    for (const slider of sliders) {
      const label = `${slider.getAttribute("aria-label") ?? ""} ${slider.name ?? ""} ${slider.className ?? ""}`.toLowerCase();
      if (!/(volume|âm lượng|sound|audio)/i.test(label)) {
        continue;
      }
      const maxVal = Number(slider.max || "1");
      const targetVal = muted
        ? 0
        : maxVal >= 99
          ? percent0to100
          : Number((percent0to100 / 100).toFixed(2));
      if (Number(slider.value) !== targetVal) {
        if (nativeValueSetter) {
          nativeValueSetter.call(slider, String(targetVal));
        } else {
          slider.value = String(targetVal);
        }
        slider.dispatchEvent(new Event("input", { bubbles: true }));
        slider.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  };

  const emitSyncEvent = (st: BridgeState) => {
    if (window.location.protocol !== "http:" && window.location.protocol !== "https:") {
      return;
    }
    const elements = collectMediaElements(document);
    const controllable = elements.filter((el) => isControllableElement(el, st));
    if (controllable.length === 0 && !st.hasVolumeOverride) {
      return;
    }
    const snap = readPlatformSnapshot(elements, st);
    if (snap.platformVolume === undefined) {
      return;
    }

    // Echo suppression when change was just applied by TabSound.
    if (
      Date.now() < st.suppressUntil &&
      st.lastProgrammaticVolume !== undefined &&
      Math.abs(snap.platformVolume - st.lastProgrammaticVolume) <= 1 &&
      Boolean(snap.platformMuted) === Boolean(st.lastProgrammaticMuted)
    ) {
      return;
    }

    window.dispatchEvent(
      new CustomEvent(SYNC_EVENT, {
        detail: {
          volume: snap.platformMuted ? 0 : snap.platformVolume,
          rawVolume: snap.platformVolume,
          isMuted: Boolean(snap.platformMuted || snap.platformVolume === 0),
          playbackState: computePlaybackState(elements, st),
          hasControllableMedia: controllable.length > 0,
        },
      }),
    );
  };

  const scheduleSyncEmit = (st: BridgeState) => {
    if (st.syncTimer !== undefined) {
      window.clearTimeout(st.syncTimer);
    }
    st.syncTimer = window.setTimeout(() => {
      st.syncTimer = undefined;
      emitSyncEvent(st);
    }, 35);
  };

  const hookYouTubePlayerEvents = (st: BridgeState) => {
    const yt = getYouTubePlayer();
    if (!yt || st.hookedYtPlayers.has(yt)) {
      return;
    }
    st.hookedYtPlayers.add(yt);
    try {
      yt.addEventListener("onVolumeChange", () => {
        scheduleSyncEmit(st);
      });
    } catch {
      // Some embeds restrict custom event listeners; native <video> volumechange covers fallback.
    }
  };

  const pickSinglePlayTarget = (
    elements: HTMLMediaElement[],
    st: BridgeState,
  ): HTMLMediaElement | undefined => {
    const pausedByUs = st.pausedElements.filter((el) => el.isConnected && el.paused && !el.ended);
    if (pausedByUs.length > 0) {
      return pausedByUs[pausedByUs.length - 1];
    }

    if (
      st.lastActiveElement &&
      st.lastActiveElement.isConnected &&
      st.lastActiveElement.paused &&
      !st.lastActiveElement.ended
    ) {
      return st.lastActiveElement;
    }

    const candidates = elements.filter((el) => el.paused && isControllableElement(el, st));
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
    const st = win[GLOBAL_KEY];
    if (st) {
      st.desiredVolume = 100;
      st.desiredMuted = false;
      st.hasVolumeOverride = false;
      st.suppressUntil = Date.now() + 300;
      st.lastProgrammaticVolume = 100;
      st.lastProgrammaticMuted = false;

      const yt = getYouTubePlayer();
      if (yt) {
        yt.unMute?.();
        yt.setVolume?.(100);
      }

      const elements = collectMediaElements(document);
      for (const el of elements) {
        const entry = st.entries.get(el);
        if (entry?.gainNode && entry.audioCtx) {
          try {
            entry.gainNode.gain.setTargetAtTime(1, entry.audioCtx.currentTime, st.timeConstant);
          } catch {
            entry.gainNode.gain.value = 1;
          }
        }
        if (!yt) {
          el.muted = false;
          el.volume = 1;
          syncCustomRangeSliders(el, 100, false);
        }
      }
    }
    return {
      mediaCount: 0,
      controllableCount: 0,
      hasPausedByUs: false,
      appliedVolume: 100,
      platformVolume: 100,
      platformMuted: false,
      boostLimited: false,
    };
  }

  let state = win[GLOBAL_KEY];
  if (!state) {
    state = {
      entries: new WeakMap<HTMLMediaElement, MediaEntry>(),
      hookedElements: new WeakSet<HTMLMediaElement>(),
      hookedYtPlayers: new WeakSet<HTMLElement>(),
      pausedElements: [],
      eventsAttached: false,
      desiredVolume: command.op === "apply" ? command.volume : 100,
      desiredMuted: command.op === "apply" ? command.muted : false,
      hasVolumeOverride: command.op === "apply",
      timeConstant: command.op === "apply" ? command.timeConstant : 0.015,
      suppressUntil: 0,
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
    const onPlayPause = (evt: Event) => {
      const target = evt.target;
      if (target instanceof HTMLMediaElement && state) {
        state.lastActiveElement = target;
        hookYouTubePlayerEvents(state);
        scheduleSyncEmit(state);
      }
    };
    const onVolumeChange = (evt: Event) => {
      const target = evt.target;
      if (target instanceof HTMLMediaElement && state) {
        hookYouTubePlayerEvents(state);
        scheduleSyncEmit(state);
      }
    };
    const onNavigate = () => {
      if (state) {
        hookYouTubePlayerEvents(state);
        scheduleSyncEmit(state);
      }
    };
    document.addEventListener("play", onPlayPause, true);
    document.addEventListener("pause", onPlayPause, true);
    document.addEventListener("volumechange", onVolumeChange, true);
    document.addEventListener("yt-navigate-finish", onNavigate, true);
  }

  hookYouTubePlayerEvents(state);
  const elements = collectMediaElements(document);

  if (command.op === "attach" || command.op === "probe") {
    const controllable = elements.filter((el) => isControllableElement(el, state));
    const snap = readPlatformSnapshot(elements, state);
    return {
      mediaCount: elements.length,
      controllableCount: controllable.length,
      hasPausedByUs: state.pausedElements.some(
        (el) => el.isConnected && el.paused && !el.ended,
      ),
      appliedVolume: state.hasVolumeOverride
        ? state.desiredVolume
        : (snap.platformVolume ?? 100),
      platformVolume: snap.platformVolume,
      platformMuted: snap.platformMuted,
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
      const snap = readPlatformSnapshot(elements, state);
      return {
        mediaCount: elements.length,
        controllableCount: controllable.length,
        hasPausedByUs: state.pausedElements.some(
          (el) => el.isConnected && el.paused && !el.ended,
        ),
        appliedVolume: state.desiredVolume,
        platformVolume: snap.platformVolume,
        platformMuted: snap.platformMuted,
        boostLimited: false,
        playbackState: computePlaybackState(elements, state) ?? "paused",
      };
    }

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
    const snap = readPlatformSnapshot(elements, state);

    return {
      mediaCount: elements.length,
      controllableCount: controllable.length,
      hasPausedByUs: state.pausedElements.some(
        (el) => el.isConnected && el.paused && !el.ended,
      ),
      appliedVolume: state.desiredVolume,
      platformVolume: snap.platformVolume,
      platformMuted: snap.platformMuted,
      boostLimited: false,
      playbackState: computePlaybackState(elements, state) ?? "paused",
      playBlocked,
    };
  }

  // Apply volume & two-way sync with platform UI!
  const effectivePercent = state.desiredMuted ? 0 : state.desiredVolume;
  const platformPercent = Math.min(100, Math.max(0, effectivePercent));
  const shouldMutePlatform = state.desiredMuted || effectivePercent === 0;
  const boostScalar = effectivePercent > 100 ? effectivePercent / 100 : 1;
  let boostLimited = false;

  state.suppressUntil = Date.now() + 300;
  state.lastProgrammaticVolume = platformPercent;
  state.lastProgrammaticMuted = shouldMutePlatform;

  // 1. Sync YouTube #movie_player directly if present so YouTube's slider & icon move immediately.
  const ytPlayer = getYouTubePlayer();
  if (ytPlayer) {
    if (shouldMutePlatform) {
      if (state.desiredVolume > 0 && state.desiredVolume <= 100) {
        ytPlayer.setVolume?.(state.desiredVolume);
      }
      ytPlayer.mute?.();
    } else {
      ytPlayer.unMute?.();
      ytPlayer.setVolume?.(platformPercent);
    }
  }

  const applyBoostToElement = async (el: HTMLMediaElement) => {
    if (!state) return;
    let entry = state.entries.get(el);
    if (!entry) {
      entry = {};
      state.entries.set(el, entry);
    }

    if (!state.hookedElements.has(el)) {
      state.hookedElements.add(el);
      el.addEventListener("play", () => {
        if (state?.hasVolumeOverride) {
          void applyToElement(el);
        }
      });
    }

    if (entry.gainNode && entry.audioCtx) {
      try {
        entry.gainNode.gain.setTargetAtTime(boostScalar, entry.audioCtx.currentTime, state.timeConstant);
      } catch {
        entry.gainNode.gain.value = boostScalar;
      }
      return;
    }

    if (boostScalar > 1) {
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
            gain.gain.setValueAtTime(boostScalar, state.audioCtx.currentTime);
            source.connect(gain);
            gain.connect(state.audioCtx.destination);
            entry.gainNode = gain;
            entry.audioCtx = state.audioCtx;
            return;
          }
        } catch {
          // Fallback safely to 100% max on element if Web Audio attach fails.
        }
      }
      boostLimited = true;
    }
  };

  const applyToElement = async (el: HTMLMediaElement) => {
    if (!state || !state.hasVolumeOverride) {
      return;
    }
    await applyBoostToElement(el);

    if (!ytPlayer) {
      const targetScalar = platformPercent / 100;
      const prevVol = el.volume;
      const prevMuted = el.muted;

      el.muted = shouldMutePlatform;
      if (!shouldMutePlatform || state.desiredVolume === 0) {
        el.volume = targetScalar;
      }
      if (prevVol === el.volume && prevMuted === el.muted) {
        el.dispatchEvent(new Event("volumechange"));
      }
      syncCustomRangeSliders(el, platformPercent, shouldMutePlatform);
    }
  };

  for (const el of elements) {
    await applyToElement(el);
  }

  if (!state.observer && document.documentElement) {
    state.observer = new MutationObserver(() => {
      hookYouTubePlayerEvents(state!);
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
  const snap = readPlatformSnapshot(elements, state);
  return {
    mediaCount: elements.length,
    controllableCount: controllable.length,
    hasPausedByUs: state.pausedElements.some(
      (el) => el.isConnected && el.paused && !el.ended,
    ),
    appliedVolume: boostLimited && effectivePercent > 100 ? 100 : effectivePercent,
    platformVolume: snap.platformVolume,
    platformMuted: snap.platformMuted,
    boostLimited,
    playbackState: computePlaybackState(elements, state),
  };
}
