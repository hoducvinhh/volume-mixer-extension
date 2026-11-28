import { afterEach, describe, expect, it, vi } from "vitest";
import { runDomVolumeScript } from "../../background/dom-audio-manager.ts";

function createMockVideo(opts: {
  paused: boolean;
  currentTime: number;
  src?: string;
  ended?: boolean;
}) {
  const video = document.createElement("video");
  let isPaused = opts.paused;
  let pauseCalls = 0;
  let playCalls = 0;

  Object.defineProperty(video, "paused", { get: () => isPaused, configurable: true });
  Object.defineProperty(video, "ended", { value: opts.ended ?? false, configurable: true });
  Object.defineProperty(video, "readyState", { value: 4, configurable: true });
  Object.defineProperty(video, "currentTime", { value: opts.currentTime, writable: true, configurable: true });
  Object.defineProperty(video, "currentSrc", {
    value: opts.src ?? "https://example.com/video.mp4",
    configurable: true,
  });
  video.pause = () => {
    pauseCalls += 1;
    isPaused = true;
  };
  video.play = async () => {
    playCalls += 1;
    isPaused = false;
  };

  return {
    video,
    getPauseCalls: () => pauseCalls,
    getPlayCalls: () => playCalls,
  };
}

describe("runPageBridgeCommand two-way sync and playback control", () => {
  afterEach(async () => {
    await runDomVolumeScript({ op: "stop" });
    delete (window as unknown as Record<string, unknown>).__tabSoundPageBridge;
    document.body.innerHTML = "";
  });

  it("syncs 1:1 with HTMLMediaElement volume, labeled volume range slider, and restores 100% on stop", async () => {
    const wrapper = document.createElement("div");
    wrapper.className = "video-player";

    const video = document.createElement("video");
    Object.defineProperty(video, "volume", { value: 0.8, writable: true, configurable: true });
    Object.defineProperty(video, "muted", { value: false, writable: true, configurable: true });
    Object.defineProperty(video, "readyState", { value: 4, configurable: true });

    const volSlider = document.createElement("input");
    volSlider.type = "range";
    volSlider.min = "0";
    volSlider.max = "1";
    volSlider.step = "0.01";
    volSlider.setAttribute("aria-label", "Change volume");
    volSlider.value = "0.8";

    const seekSlider = document.createElement("input");
    seekSlider.type = "range";
    seekSlider.min = "0";
    seekSlider.max = "100";
    seekSlider.setAttribute("aria-label", "Seek timeline");
    seekSlider.value = "12";

    wrapper.appendChild(video);
    wrapper.appendChild(volSlider);
    wrapper.appendChild(seekSlider);
    document.body.appendChild(wrapper);

    // Extension -> Page (50%) syncs video.volume = 0.5 AND volume slider, never touching seek slider.
    const res50 = await runDomVolumeScript({
      op: "apply",
      volume: 50,
      muted: false,
      timeConstant: 0.015,
    });
    expect(res50.mediaCount).toBe(1);
    expect(video.volume).toBeCloseTo(0.5, 5);
    expect(Number(volSlider.value)).toBeCloseTo(0.5, 5);
    expect(seekSlider.value).toBe("12");

    // Dynamically added media element inherits 50%.
    const audio = document.createElement("audio");
    Object.defineProperty(audio, "volume", { value: 1.0, writable: true, configurable: true });
    Object.defineProperty(audio, "muted", { value: false, writable: true, configurable: true });
    document.body.appendChild(audio);
    await new Promise((r) => setTimeout(r, 10));
    expect(audio.volume).toBeCloseTo(0.5, 5);

    // Mute -> sets muted=true.
    await runDomVolumeScript({ op: "apply", volume: 50, muted: true, timeConstant: 0.015 });
    expect(video.muted).toBe(true);
    expect(audio.muted).toBe(true);
    expect(Number(volSlider.value)).toBe(0);

    // Stop restores 100% unmuted.
    await runDomVolumeScript({ op: "stop" });
    expect(video.volume).toBeCloseTo(1.0, 5);
    expect(video.muted).toBe(false);
    expect(audio.volume).toBeCloseTo(1.0, 5);
    expect(audio.muted).toBe(false);
  });

  it("syncs two-way with YouTube #movie_player setVolume/getVolume/mute/unMute", async () => {
    let ytVol = 70;
    let ytMuted = false;

    const ytPlayer = document.createElement("div") as unknown as HTMLElement & {
      getVolume: () => number;
      setVolume: (v: number) => void;
      isMuted: () => boolean;
      mute: () => void;
      unMute: () => void;
    };
    ytPlayer.id = "movie_player";
    ytPlayer.getVolume = () => ytVol;
    ytPlayer.setVolume = (v: number) => {
      ytVol = v;
    };
    ytPlayer.isMuted = () => ytMuted;
    ytPlayer.mute = () => {
      ytMuted = true;
    };
    ytPlayer.unMute = () => {
      ytMuted = false;
    };

    const mock = createMockVideo({ paused: false, currentTime: 10 });
    ytPlayer.appendChild(mock.video);
    document.body.appendChild(ytPlayer);

    // Probe reads YouTube slider's exact 70%.
    const probe = await runDomVolumeScript({ op: "probe" });
    expect(probe.platformVolume).toBe(70);
    expect(probe.platformMuted).toBe(false);

    // Extension -> YouTube sets 35%.
    await runDomVolumeScript({ op: "apply", volume: 35, muted: false, timeConstant: 0.015 });
    expect(ytVol).toBe(35);
    expect(ytMuted).toBe(false);

    // Extension Mute -> YouTube muted while preserving 35% slider value.
    await runDomVolumeScript({ op: "apply", volume: 35, muted: true, timeConstant: 0.015 });
    expect(ytMuted).toBe(true);
    expect(ytVol).toBe(35);

    // YouTube -> Extension sync event after echo window expires.
    const syncListener = vi.fn();
    window.addEventListener("tabsound:sync-to-ext", syncListener);

    await new Promise((r) => setTimeout(r, 320));
    ytMuted = false;
    ytVol = 22;
    mock.video.dispatchEvent(new Event("volumechange"));
    await new Promise((r) => setTimeout(r, 60));

    expect(syncListener).toHaveBeenCalled();
    const detail = (syncListener.mock.calls[0]?.[0] as CustomEvent).detail;
    expect(detail.volume).toBe(22);
    expect(detail.isMuted).toBe(false);

    window.removeEventListener("tabsound:sync-to-ext", syncListener);
  });

  it("pauses playing media elements and resumes only the paused active element without starting preloaded next video", async () => {
    const main = createMockVideo({
      paused: false,
      currentTime: 42,
      src: "https://example.com/main.mp4",
    });
    const nextUp = createMockVideo({
      paused: true,
      currentTime: 0,
      src: "https://example.com/next.mp4",
    });
    document.body.appendChild(main.video);
    document.body.appendChild(nextUp.video);

    const probePlaying = await runDomVolumeScript({ op: "probe" });
    expect(probePlaying.controllableCount).toBe(1);
    expect(probePlaying.playbackState).toBe("playing");

    const pausedRes = await runDomVolumeScript({ op: "playback", action: "pause" });
    expect(main.getPauseCalls()).toBe(1);
    expect(nextUp.getPauseCalls()).toBe(0);
    expect(pausedRes.playbackState).toBe("paused");

    const playRes = await runDomVolumeScript({ op: "playback", action: "play" });
    expect(main.getPlayCalls()).toBe(1);
    expect(nextUp.getPlayCalls()).toBe(0);
    expect(playRes.playbackState).toBe("playing");
  });

  it("never triggers play on a background/next video when another video is already playing", async () => {
    const main = createMockVideo({ paused: false, currentTime: 15 });
    const nextUp = createMockVideo({ paused: true, currentTime: 0 });
    document.body.appendChild(main.video);
    document.body.appendChild(nextUp.video);

    const res = await runDomVolumeScript({ op: "playback", action: "play" });
    expect(res.playbackState).toBe("playing");
    expect(nextUp.getPlayCalls()).toBe(0);
  });

  it("reports controllableCount === 0 for unstarted paused videos at 0:00", async () => {
    const idlePreview = createMockVideo({ paused: true, currentTime: 0 });
    document.body.appendChild(idlePreview.video);

    const probe = await runDomVolumeScript({ op: "probe" });
    expect(probe.mediaCount).toBe(1);
    expect(probe.controllableCount).toBe(0);
    expect(probe.playbackState).toBeUndefined();
  });
});
