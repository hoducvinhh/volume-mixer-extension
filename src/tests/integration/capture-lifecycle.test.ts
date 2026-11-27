import { describe, expect, it, vi } from "vitest";
import { CaptureManager } from "../../background/capture-manager.ts";
import { ControllerWindowManager } from "../../background/controller-window-manager.ts";
import { OffscreenManager } from "../../background/offscreen-manager.ts";
import { SessionStore } from "../../background/session-store.ts";
import { reconcileSessionOnStartup } from "../../background/tab-lifecycle.ts";
import { AudioEngine } from "../../offscreen/audio-engine.ts";
import { toErrorInfo } from "../../shared/errors.ts";
import {
  createRequestId,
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
  let streamCounter = 0;
  const tracksByStreamId = new Map<string, MockMediaStreamTrack>();
  const controllerMessages: ControllerIncomingMessage[] = [];
  const openWindows = new Map<number, chrome.windows.Window>();
  let nextWindowId = 100;

  let captureManager!: CaptureManager;

  const audioEngine = new AudioEngine({
    createAudioContext: () => audioContext as unknown as AudioContext,
    getUserMedia: async (constraints) => {
      const audio = constraints.audio as unknown as {
        mandatory: { chromeMediaSourceId: string };
      };
      const streamId = audio.mandatory.chromeMediaSourceId;
      const track = new MockMediaStreamTrack(`track-${streamId}`);
      tracksByStreamId.set(streamId, track);
      return new MockMediaStream([track], `media-${streamId}`) as unknown as MediaStream;
    },
    onPipelineEnded: (tabId) => {
      void captureManager.handleMessage({
        target: "service-worker",
        type: "PIPELINE_ENDED",
        requestId: createRequestId(),
        tabId,
      });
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

  const controllerWindow = new ControllerWindowManager(sessionStore, {
    getWindow: async (id) => {
      const win = openWindows.get(id);
      if (!win) throw new Error("Window not found");
      return win;
    },
    createWindow: async (data) => {
      const id = nextWindowId++;
      const win = { id, ...data } as chrome.windows.Window;
      openWindows.set(id, win);
      return win;
    },
    updateWindow: async (id) => {
      const win = openWindows.get(id);
      if (!win) throw new Error("Window not found");
      return win;
    },
    removeWindow: async (id) => {
      openWindows.delete(id);
    },
    getURL: (p) => `chrome-extension://test/${p}`,
    sendMessage: async (msg) => {
      controllerMessages.push(msg);
    },
  });

  const getMediaStreamId = vi.fn(async ({ targetTabId }: { targetTabId: number }) => {
    streamCounter += 1;
    return `sid-${targetTabId}-${streamCounter}`;
  });

  captureManager = new CaptureManager({
    sessionStore,
    offscreen,
    controllerWindow,
    tabApi: {
      getMediaStreamId,
      getTab: async (tabId) => ({ id: tabId, url: "https://example.com" }) as chrome.tabs.Tab,
    },
  });

  return {
    sessionStore,
    offscreen,
    controllerWindow,
    captureManager,
    audioEngine,
    getMediaStreamId,
    openWindows,
    controllerMessages,
    tracksByStreamId,
    isOffscreenOpen: () => offscreenOpen,
    forceCloseOffscreen: () => {
      offscreenOpen = false;
    },
  };
}

describe("Capture lifecycle integration", () => {
  it("captures Tab A & Tab B concurrently, reuses single controller, and cleans up on tab close", async () => {
    const h = createWiredHarness();

    await h.captureManager.handleActionClick({
      id: 1,
      title: "YouTube",
      url: "https://www.youtube.com/watch?v=1",
    } as chrome.tabs.Tab);

    expect(h.isOffscreenOpen()).toBe(true);
    expect(h.openWindows.size).toBe(1);
    expect((await h.sessionStore.getTabState(1))?.status).toBe("ACTIVE");

    // Re-clicking Tab A does NOT call getMediaStreamId a second time (E-10).
    await h.captureManager.handleActionClick({
      id: 1,
      title: "YouTube",
      url: "https://www.youtube.com/watch?v=1",
    } as chrome.tabs.Tab);
    expect(h.getMediaStreamId).toHaveBeenCalledTimes(1);

    // Click on Tab B captures Tab B and reuses existing controller window via SELECT_TAB.
    await h.captureManager.handleActionClick({
      id: 2,
      title: "Spotify",
      url: "https://open.spotify.com",
    } as chrome.tabs.Tab);

    expect(h.getMediaStreamId).toHaveBeenCalledTimes(2);
    expect(h.openWindows.size).toBe(1);
    expect(h.audioEngine.getPipelineCount()).toBe(2);
    expect(h.controllerMessages.some((m) => m.type === "SELECT_TAB" && m.tabId === 2)).toBe(true);

    // Set volume independently for Tab A = 30%.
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

    // Removing Tab A cleans Tab A only; Tab B keeps running and offscreen remains open.
    await h.captureManager.handleTabRemoved(1);
    expect(await h.sessionStore.getTabState(1)).toBeUndefined();
    expect((await h.sessionStore.getTabState(2))?.status).toBe("ACTIVE");
    expect(h.audioEngine.getPipelineCount()).toBe(1);
    expect(h.isOffscreenOpen()).toBe(true);

    // Stopping Tab B moves Tab B to NOT_ENABLED and closes idle offscreen document.
    const stopRes = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "STOP_CAPTURE",
      requestId: "stop-2",
      tabId: 2,
    });
    expect(stopRes.ok).toBe(true);
    expect((await h.sessionStore.getTabState(2))?.status).toBe("NOT_ENABLED");
    expect(h.audioEngine.getPipelineCount()).toBe(0);
    expect(h.isOffscreenOpen()).toBe(false);
  });

  it("blocks unsupported URLs before starting capture or offscreen document", async () => {
    const h = createWiredHarness();

    await h.captureManager.handleActionClick({
      id: 9,
      title: "Settings",
      url: "chrome://settings",
    } as chrome.tabs.Tab);

    expect(h.getMediaStreamId).not.toHaveBeenCalled();
    expect(h.isOffscreenOpen()).toBe(false);
    expect((await h.sessionStore.getTabState(9))?.status).toBe("UNSUPPORTED");
  });

  it("prunes stale ACTIVE entries on startup reconciliation when offscreen no longer exists (E-09)", async () => {
    const h = createWiredHarness();

    await h.captureManager.handleActionClick({
      id: 3,
      title: "Meet",
      url: "https://meet.google.com/abc",
    } as chrome.tabs.Tab);
    expect((await h.sessionStore.getTabState(3))?.status).toBe("ACTIVE");

    // Simulate browser restart / offscreen gone.
    h.forceCloseOffscreen();

    await reconcileSessionOnStartup({
      sessionStore: h.sessionStore,
      offscreen: h.offscreen,
      controllerWindow: h.controllerWindow,
      captureManager: h.captureManager,
    });

    expect(await h.sessionStore.getTabState(3)).toBeUndefined();
  });
});
