import { describe, expect, it } from "vitest";
import { CaptureManager } from "../../background/capture-manager.ts";
import { OffscreenManager } from "../../background/offscreen-manager.ts";
import { SessionStore } from "../../background/session-store.ts";
import { reconcileSessionOnStartup } from "../../background/tab-lifecycle.ts";
import { AudioEngine } from "../../offscreen/audio-engine.ts";
import { toErrorInfo } from "../../shared/errors.ts";
import {
  failResult,
  okResult,
  type CommandResult,
  type ControllerIncomingMessage,
  type OffscreenCommandMessage,
} from "../../shared/messages.ts";
import {
  InMemorySessionStorage,
  MockAudioContext,
  MockMediaStream,
  MockMediaStreamTrack,
} from "../fixtures/web-audio-mock.ts";

function createWiredHarness() {
  const storage = new InMemorySessionStorage();
  const sessionStore = new SessionStore(storage);
  const audioContext = new MockAudioContext();

  let offscreenOpen = false;
  const popupMessages: ControllerIncomingMessage[] = [];

  const audioEngine = new AudioEngine({
    createAudioContext: () => audioContext as unknown as AudioContext,
    getUserMedia: async (constraints) => {
      const audio = constraints.audio as unknown as {
        mandatory: { chromeMediaSourceId: string };
      };
      const streamId = audio.mandatory.chromeMediaSourceId;
      const track = new MockMediaStreamTrack(`track-${streamId}`);
      return new MockMediaStream([track], `media-${streamId}`) as unknown as MediaStream;
    },
  });

  const dispatchOffscreen = async <T>(msg: OffscreenCommandMessage): Promise<CommandResult<T>> => {
    try {
      switch (msg.type) {
        case "START_CAPTURE":
          return okResult(
            msg.requestId,
            await audioEngine.startCapture(msg.tabId, msg.streamId, msg.initialVolume),
          ) as CommandResult<T>;
        case "SET_VOLUME":
          return okResult(
            msg.requestId,
            audioEngine.setVolume(msg.tabId, msg.volume),
          ) as CommandResult<T>;
        case "SET_MUTE":
          return okResult(
            msg.requestId,
            audioEngine.setMute(msg.tabId, msg.muted),
          ) as CommandResult<T>;
        case "RESET_VOLUME":
          return okResult(msg.requestId, audioEngine.resetVolume(msg.tabId)) as CommandResult<T>;
        case "STOP_CAPTURE":
          return okResult(msg.requestId, await audioEngine.stopCapture(msg.tabId)) as CommandResult<T>;
        case "GET_PIPELINE_STATUS":
          return okResult(msg.requestId, audioEngine.getStatus(msg.tabId)) as CommandResult<T>;
        case "RESUME_AUDIO_CONTEXT":
          return okResult(
            msg.requestId,
            await audioEngine.resumeAudioContext(msg.tabId),
          ) as CommandResult<T>;
      }
    } catch (error) {
      const info = toErrorInfo(error);
      return failResult(msg.requestId, info.code, info.message);
    }
  };

  const offscreen = new OffscreenManager({
    getContexts: async () =>
      offscreenOpen ? ([{ contextType: "OFFSCREEN_DOCUMENT" }] as chrome.runtime.ExtensionContext[]) : [],
    getURL: (p) => `chrome-extension://test/${p}`,
    createDocument: async () => {
      offscreenOpen = true;
    },
    closeDocument: async () => {
      offscreenOpen = false;
    },
    sendMessage: dispatchOffscreen,
  });

  const captureManager = new CaptureManager({
    sessionStore,
    offscreen,
    notifyPopup: async (msg) => {
      popupMessages.push(msg);
    },
  });

  return {
    sessionStore,
    offscreen,
    captureManager,
    audioEngine,
    popupMessages,
    isOffscreenOpen: () => offscreenOpen,
    forceCloseOffscreen: () => {
      offscreenOpen = false;
    },
  };
}

describe("Popup Capture lifecycle integration", () => {
  it("captures Tab A & Tab B concurrently from popup, preserves state on reopen, and cleans up", async () => {
    const h = createWiredHarness();

    // 1. Popup opens on Tab A -> GET_TAB_STATE returns null -> START_POPUP_CAPTURE starts pipeline.
    const stateBeforeA = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "GET_TAB_STATE",
      requestId: "g1",
      tab: { tabId: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
    });
    expect(stateBeforeA.ok && stateBeforeA.data).toBeNull();

    const startA = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "START_POPUP_CAPTURE",
      requestId: "s1",
      tab: { tabId: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
      streamId: "sid-1",
    });
    expect(startA.ok).toBe(true);
    expect(h.isOffscreenOpen()).toBe(true);
    expect((await h.sessionStore.getTabState(1))?.status).toBe("ACTIVE");

    // 2. GET_ALL_TAB_STATES returns all live managed pipelines reconciled from Offscreen.
    const allRes = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "GET_ALL_TAB_STATES",
      requestId: "all-1",
    });
    expect(allRes.ok).toBe(true);
    if (allRes.ok) {
      const map = allRes.data as Record<string, { status: string }>;
      expect(map["1"]?.status).toBe("ACTIVE");
    }

    // Re-opening popup on Tab A returns live ACTIVE state without creating duplicate pipeline.
    const reopenA = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "GET_TAB_STATE",
      requestId: "g2",
      tab: { tabId: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
    });
    expect(reopenA.ok).toBe(true);
    if (reopenA.ok) {
      expect((reopenA.data as { status: string }).status).toBe("ACTIVE");
    }

    // 3. Popup opens on Tab B -> captures Tab B concurrently.
    const startB = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "START_POPUP_CAPTURE",
      requestId: "s2",
      tab: { tabId: 2, title: "Spotify", url: "https://open.spotify.com" },
      streamId: "sid-2",
    });
    expect(startB.ok).toBe(true);
    expect(h.audioEngine.getPipelineCount()).toBe(2);

    // 4. Independent volume change on Tab A = 30%.
    const volRes = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_VOLUME",
      requestId: "v1",
      tabId: 1,
      volume: 30,
    });
    expect(volRes.ok).toBe(true);
    expect((await h.sessionStore.getTabState(1))?.volume).toBe(30);
    expect((await h.sessionStore.getTabState(2))?.volume).toBe(100);

    // 5. Closing Tab A cleans Tab A only; Tab B keeps playing.
    await h.captureManager.handleTabRemoved(1);
    expect(await h.sessionStore.getTabState(1)).toBeUndefined();
    expect((await h.sessionStore.getTabState(2))?.status).toBe("ACTIVE");
    expect(h.audioEngine.getPipelineCount()).toBe(1);
    expect(h.isOffscreenOpen()).toBe(true);

    // 6. Stopping Tab B transitions to NOT_ENABLED and closes idle offscreen document.
    const stopRes = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "STOP_CAPTURE",
      requestId: "stop-2",
      tabId: 2,
    });
    expect(stopRes.ok).toBe(true);
    expect(await h.sessionStore.getTabState(2)).toBeUndefined();
    expect(h.audioEngine.getPipelineCount()).toBe(0);
    expect(h.isOffscreenOpen()).toBe(false);
  });

  it("prunes stale ACTIVE entries on startup reconciliation when offscreen no longer exists (E-09)", async () => {
    const h = createWiredHarness();

    await h.captureManager.handleMessage({
      target: "service-worker",
      type: "START_POPUP_CAPTURE",
      requestId: "s3",
      tab: { tabId: 3, title: "Meet", url: "https://meet.google.com/abc" },
      streamId: "sid-3",
    });
    expect((await h.sessionStore.getTabState(3))?.status).toBe("ACTIVE");

    h.forceCloseOffscreen();

    await reconcileSessionOnStartup({
      sessionStore: h.sessionStore,
      offscreen: h.offscreen,
      captureManager: h.captureManager,
    });

    expect(await h.sessionStore.getTabState(3)).toBeUndefined();
  });
});
