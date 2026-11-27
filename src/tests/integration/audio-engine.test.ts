import { describe, expect, it, vi } from "vitest";
import { AudioEngine } from "../../offscreen/audio-engine.ts";
import { TabSoundError } from "../../shared/errors.ts";
import {
  MockAudioContext,
  MockMediaStream,
  MockMediaStreamTrack,
} from "../fixtures/web-audio-mock.ts";

describe("AudioEngine integration", () => {
  it("creates source -> GainNode -> destination and prevents duplicate pipelines per tabId", async () => {
    const context = new MockAudioContext();
    const track = new MockMediaStreamTrack("t1");
    const stream = new MockMediaStream([track]);
    const getUserMedia = vi.fn(async () => stream as unknown as MediaStream);

    const engine = new AudioEngine({
      createAudioContext: () => context as unknown as AudioContext,
      getUserMedia,
    });

    const first = await engine.startCapture(101, "stream-id-1", 100);
    const second = await engine.startCapture(101, "stream-id-2", 100);

    expect(first.status).toBe("ACTIVE");
    expect(second.tabId).toBe(101);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(engine.getPipelineCount()).toBe(1);
    expect(context.createdSources).toHaveLength(1);
    expect(context.createdGains).toHaveLength(1);
    expect(context.createdSources[0]?.connectedTo).toContain(context.createdGains[0]);
    expect(context.createdGains[0]?.connectedTo).toContain(context.destination);
  });

  it("updates GainNode smoothly without recreating MediaStream or AudioContext", async () => {
    const context = new MockAudioContext();
    const stream = new MockMediaStream([new MockMediaStreamTrack("t1")]);
    const getUserMedia = vi.fn(async () => stream as unknown as MediaStream);
    const createAudioContext = vi.fn(() => context as unknown as AudioContext);

    const engine = new AudioEngine({ createAudioContext, getUserMedia });
    await engine.startCapture(1, "s1", 100);

    const status35 = engine.setVolume(1, 35);
    expect(status35.volume).toBe(35);
    expect(context.createdGains[0]?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0.35,
      context.currentTime,
      expect.any(Number),
    );
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(createAudioContext).toHaveBeenCalledTimes(1);
  });

  it("isolates gain controls across concurrent tabs and closes AudioContext only when idle", async () => {
    const context = new MockAudioContext();
    const trackA = new MockMediaStreamTrack("track-a");
    const trackB = new MockMediaStreamTrack("track-b");
    const streams = [
      new MockMediaStream([trackA], "stream-a"),
      new MockMediaStream([trackB], "stream-b"),
    ];
    let idx = 0;

    const engine = new AudioEngine({
      createAudioContext: () => context as unknown as AudioContext,
      getUserMedia: async () => streams[idx++] as unknown as MediaStream,
    });

    await engine.startCapture(10, "s-a", 100);
    await engine.startCapture(20, "s-b", 100);
    expect(engine.getPipelineCount()).toBe(2);

    engine.setVolume(10, 25);
    expect(context.createdGains[0]?.gain.value).toBeCloseTo(0.25, 5);
    expect(context.createdGains[1]?.gain.value).toBeCloseTo(1.0, 5);

    // Stop tab 10 -> trackA stopped & disconnected, tab 20 continues running, AudioContext stays open.
    await engine.stopCapture(10);
    expect(trackA.stopCalls).toBe(1);
    expect(context.createdSources[0]?.disconnectCalls).toBe(1);
    expect(context.createdGains[0]?.disconnectCalls).toBe(1);
    expect(trackB.stopCalls).toBe(0);
    expect(context.closeCalls).toBe(0);
    expect(engine.getPipelineCount()).toBe(1);

    // Stop last tab -> AudioContext closes cleanly.
    await engine.stopCapture(20);
    expect(trackB.stopCalls).toBe(1);
    expect(context.closeCalls).toBe(1);
    expect(engine.getPipelineCount()).toBe(0);
  });
});
