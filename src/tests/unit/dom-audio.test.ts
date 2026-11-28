import { afterEach, describe, expect, it } from "vitest";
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

describe("runDomVolumeScript in-page controller", () => {
  afterEach(async () => {
    await runDomVolumeScript({ op: "stop" });
    document.body.innerHTML = "";
  });

  it("scales HTMLMediaElement volume, mutes, restores baseVolume on stop, and handles dynamic elements", async () => {
    const video = document.createElement("video");
    Object.defineProperty(video, "volume", { value: 0.8, writable: true, configurable: true });
    Object.defineProperty(video, "muted", { value: false, writable: true, configurable: true });
    document.body.appendChild(video);

    const res50 = await runDomVolumeScript({
      op: "apply",
      volume: 50,
      muted: false,
      timeConstant: 0.015,
    });
    expect(res50.mediaCount).toBe(1);
    expect(video.volume).toBeCloseTo(0.4, 5);
    expect(video.muted).toBe(false);

    const audio = document.createElement("audio");
    Object.defineProperty(audio, "volume", { value: 1.0, writable: true, configurable: true });
    Object.defineProperty(audio, "muted", { value: false, writable: true, configurable: true });
    document.body.appendChild(audio);
    await new Promise((r) => setTimeout(r, 10));
    expect(audio.volume).toBeCloseTo(0.5, 5);

    await runDomVolumeScript({ op: "apply", volume: 50, muted: true, timeConstant: 0.015 });
    expect(video.muted).toBe(true);
    expect(audio.muted).toBe(true);

    await runDomVolumeScript({ op: "stop" });
    expect(video.volume).toBeCloseTo(0.8, 5);
    expect(video.muted).toBe(false);
    expect(audio.volume).toBeCloseTo(1.0, 5);
    expect(audio.muted).toBe(false);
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

    // Pause -> only main pauses; nextUp untouched.
    const pausedRes = await runDomVolumeScript({ op: "playback", action: "pause" });
    expect(main.getPauseCalls()).toBe(1);
    expect(nextUp.getPauseCalls()).toBe(0);
    expect(pausedRes.playbackState).toBe("paused");

    // Play -> resumes ONLY main, NEVER starts nextUp!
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
