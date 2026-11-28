import { afterEach, describe, expect, it } from "vitest";
import { runDomVolumeScript } from "../../background/dom-audio-manager.ts";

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

    // 50% of baseVolume (0.8) = 0.4
    const res50 = await runDomVolumeScript({
      op: "apply",
      volume: 50,
      muted: false,
      timeConstant: 0.015,
    });
    expect(res50.mediaCount).toBe(1);
    expect(video.volume).toBeCloseTo(0.4, 5);
    expect(video.muted).toBe(false);

    // Dynamically added audio element inherits 50% volume.
    const audio = document.createElement("audio");
    Object.defineProperty(audio, "volume", { value: 1.0, writable: true, configurable: true });
    Object.defineProperty(audio, "muted", { value: false, writable: true, configurable: true });
    document.body.appendChild(audio);
    await new Promise((r) => setTimeout(r, 10));
    expect(audio.volume).toBeCloseTo(0.5, 5);

    // Mute -> sets muted=true & volume=0
    await runDomVolumeScript({ op: "apply", volume: 50, muted: true, timeConstant: 0.015 });
    expect(video.muted).toBe(true);
    expect(audio.muted).toBe(true);

    // Stop restores original baseVolumes (0.8 and 1.0) and unmutes.
    await runDomVolumeScript({ op: "stop" });
    expect(video.volume).toBeCloseTo(0.8, 5);
    expect(video.muted).toBe(false);
    expect(audio.volume).toBeCloseTo(1.0, 5);
    expect(audio.muted).toBe(false);
  });

  it("pauses playing media elements and resumes the paused elements on play", async () => {
    const video = document.createElement("video");
    let paused = false;
    let pauseCalls = 0;
    let playCalls = 0;

    Object.defineProperty(video, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(video, "ended", { value: false, configurable: true });
    Object.defineProperty(video, "readyState", { value: 4, configurable: true });
    Object.defineProperty(video, "currentSrc", { value: "https://example.com/v.mp4", configurable: true });
    video.pause = () => {
      pauseCalls += 1;
      paused = true;
    };
    video.play = async () => {
      playCalls += 1;
      paused = false;
    };
    document.body.appendChild(video);

    const pausedRes = await runDomVolumeScript({ op: "playback", action: "pause" });
    expect(pauseCalls).toBe(1);
    expect(pausedRes.playbackState).toBe("paused");

    const playRes = await runDomVolumeScript({ op: "playback", action: "play" });
    expect(playCalls).toBe(1);
    expect(playRes.playbackState).toBe("playing");
  });
});
