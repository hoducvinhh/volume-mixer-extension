import { describe, expect, it, vi } from "vitest";
import { CaptureManager } from "../../background/capture-manager.ts";
import { DomAudioManager, type DomFrameResult } from "../../background/dom-audio-manager.ts";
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

function createWiredHarness(options?: {
  domFrameResult?: DomFrameResult;
}) {
  const storage = new InMemorySessionStorage();
  const sessionStore = new SessionStore(storage);
  const audioContext = new MockAudioContext();

  let offscreenOpen = false;
  const popupMessages: ControllerIncomingMessage[] = [];
  const domAppliedCalls: Array<{ tabId: number; volume: number; muted: boolean }> = [];
  const domStopCalls: number[] = [];
  const tabMuteCalls: Array<{ tabId: number; muted: boolean }> = [];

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

  const executeScript = vi.fn(
    async (
      tabId: number,
      _func: unknown,
      [cmd]: [{ op: string; volume?: number; muted?: boolean; action?: "play" | "pause" }],
    ) => {
      if (cmd.op === "probe") {
        const isStaticTab = tabId === 99;
        return [
          {
            frameId: 0,
            result: {
              mediaCount: isStaticTab ? 0 : 1,
              controllableCount: isStaticTab ? 0 : 1,
              hasPausedByUs: false,
              appliedVolume: 100,
              platformVolume: isStaticTab ? undefined : 25,
              platformMuted: false,
              boostLimited: false,
              playbackState: isStaticTab ? undefined : ("playing" as const),
            },
          },
        ];
      }
      if (cmd.op === "stop") {
        domStopCalls.push(tabId);
        return [
          {
            frameId: 0,
            result: {
              mediaCount: 1,
              controllableCount: 1,
              hasPausedByUs: false,
              appliedVolume: 100,
              boostLimited: false,
            },
          },
        ];
      }
      if (cmd.op === "playback") {
        return [
          {
            frameId: 0,
            result: {
              mediaCount: 1,
              controllableCount: 1,
              hasPausedByUs: cmd.action === "pause",
              appliedVolume: 100,
              boostLimited: false,
              playbackState: cmd.action === "pause" ? ("paused" as const) : ("playing" as const),
            },
          },
        ];
      }
      const vol = cmd.volume ?? 100;
      const muted = Boolean(cmd.muted);
      domAppliedCalls.push({ tabId, volume: vol, muted });
      if (options?.domFrameResult) {
        return [{ frameId: 0, result: options.domFrameResult }];
      }
      return [
        {
          frameId: 0,
          result: {
            mediaCount: 1,
            controllableCount: 1,
            hasPausedByUs: false,
            appliedVolume: muted ? 0 : vol,
            boostLimited: false,
          },
        },
      ];
    },
  );

  const domAudio = new DomAudioManager({
    executeScript,
    ensureIsolatedRelay: async () => undefined,
    setTabMuted: async (tabId, muted) => {
      tabMuteCalls.push({ tabId, muted });
    },
  });

  const captureManager = new CaptureManager({
    sessionStore,
    offscreen,
    domAudio,
    notifyPopup: async (msg) => {
      popupMessages.push(msg);
    },
  });

  return {
    sessionStore,
    offscreen,
    domAudio,
    captureManager,
    audioEngine,
    popupMessages,
    domAppliedCalls,
    domStopCalls,
    tabMuteCalls,
    isOffscreenOpen: () => offscreenOpen,
    forceCloseOffscreen: () => {
      offscreenOpen = false;
    },
  };
}

describe("Dual-engine capture & background DOM lifecycle integration", () => {
  it("controls active tab via tabCapture AND background tabs directly via DomAudioManager without switching", async () => {
    const h = createWiredHarness();

    // 1. Active tab (1) uses tabCapture.
    const startA = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "START_POPUP_CAPTURE",
      requestId: "s1",
      tab: { tabId: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
      streamId: "sid-1",
    });
    expect(startA.ok).toBe(true);
    expect((await h.sessionStore.getTabState(1))?.controlMode).toBe("tabCapture");

    // 2. Background tab (2) is adjusted directly via SET_VOLUME without START_POPUP_CAPTURE.
    const setBg = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_VOLUME",
      requestId: "bg-1",
      tabId: 2,
      volume: 45,
      tab: { tabId: 2, title: "Google Meet", url: "https://meet.google.com/abc" },
    });
    expect(setBg.ok).toBe(true);
    expect(h.domAppliedCalls).toContainEqual({ tabId: 2, volume: 45, muted: false });

    const bgState = await h.sessionStore.getTabState(2);
    expect(bgState?.controlMode).toBe("dom");
    expect(bgState?.volume).toBe(45);
    expect(bgState?.status).toBe("ACTIVE");

    // 3. Mute & Unmute background tab preserves lastNonZeroVolume = 45.
    const muteBg = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_MUTE",
      requestId: "bg-mute",
      tabId: 2,
      muted: true,
    });
    expect(muteBg.ok).toBe(true);
    expect((await h.sessionStore.getTabState(2))?.status).toBe("MUTED");
    expect(h.domAppliedCalls).toContainEqual({ tabId: 2, volume: 0, muted: true });
    expect(h.tabMuteCalls).toContainEqual({ tabId: 2, muted: false });

    const unmuteBg = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_MUTE",
      requestId: "bg-unmute",
      tabId: 2,
      muted: false,
    });
    expect(unmuteBg.ok).toBe(true);
    expect((await h.sessionStore.getTabState(2))?.volume).toBe(45);
    expect(h.tabMuteCalls).toContainEqual({ tabId: 2, muted: false });

    // 3b. Pause and resume background tab without touching volume (45%).
    const pauseBg = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_PLAYBACK",
      requestId: "bg-pause",
      tabId: 2,
      action: "pause",
    });
    expect(pauseBg.ok).toBe(true);
    expect((await h.sessionStore.getTabState(2))?.playbackState).toBe("paused");
    expect((await h.sessionStore.getTabState(2))?.volume).toBe(45);

    const playBg = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_PLAYBACK",
      requestId: "bg-play",
      tabId: 2,
      action: "play",
    });
    expect(playBg.ok).toBe(true);
    expect((await h.sessionStore.getTabState(2))?.playbackState).toBe("playing");

    // 4. Stop background tab calls DomAudioManager.stop and clears session.
    const stopBg = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "STOP_CAPTURE",
      requestId: "bg-stop",
      tabId: 2,
    });
    expect(stopBg.ok).toBe(true);
    expect(h.domStopCalls).toContain(2);
    expect(await h.sessionStore.getTabState(2)).toBeUndefined();

    // 5. Removing Tab A cleans offscreen pipeline.
    await h.captureManager.handleTabRemoved(1);
    expect(h.audioEngine.getPipelineCount()).toBe(0);
    expect(h.isOffscreenOpen()).toBe(false);
  });

  it("caps reported volume at 100% with boostLimited flag when background DOM blocks >100% boost", async () => {
    const h = createWiredHarness({
      domFrameResult: {
        mediaCount: 1,
        controllableCount: 1,
        hasPausedByUs: false,
        appliedVolume: 100,
        boostLimited: true,
      },
    });

    const res = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_VOLUME",
      requestId: "cap-1",
      tabId: 8,
      volume: 150,
      tab: { tabId: 8, title: "CDN Audio", url: "https://example.com" },
    });

    expect(res.ok).toBe(true);
    const saved = await h.sessionStore.getTabState(8);
    expect(saved?.volume).toBe(100);
    expect(saved?.boostLimited).toBe(true);
  });

  it("preserves DOM-controlled tabs while pruning stale tabCapture entries on startup reconciliation", async () => {
    const h = createWiredHarness();

    await h.captureManager.handleMessage({
      target: "service-worker",
      type: "START_POPUP_CAPTURE",
      requestId: "s3",
      tab: { tabId: 3, title: "TabCapture", url: "https://example.com" },
      streamId: "sid-3",
    });
    await h.captureManager.handleMessage({
      target: "service-worker",
      type: "SET_VOLUME",
      requestId: "d4",
      tabId: 4,
      volume: 60,
      tab: { tabId: 4, title: "Background DOM", url: "https://youtube.com" },
    });

    h.forceCloseOffscreen();

    await reconcileSessionOnStartup({
      sessionStore: h.sessionStore,
      offscreen: h.offscreen,
      captureManager: h.captureManager,
    });

    expect(await h.sessionStore.getTabState(3)).toBeUndefined();
    expect((await h.sessionStore.getTabState(4))?.volume).toBe(60);
  });

  it("probes open tabs and syncs initial platformVolume and PAGE_MEDIA_SYNC updates", async () => {
    const h = createWiredHarness();

    const res = await h.captureManager.handleMessage({
      target: "service-worker",
      type: "GET_ALL_TAB_STATES",
      requestId: "probe-1",
      probeTabIds: [5, 99],
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      const map = res.data as Record<string, { hasControllableMedia?: boolean; volume?: number }>;
      expect(map["5"]?.hasControllableMedia).toBe(true);
      expect(map["5"]?.volume).toBe(25);
      expect(map["99"]).toBeUndefined();
    }

    // Platform page change (e.g. YouTube slider dragged to 72%) updates SessionStore & notifies popup.
    const syncRes = await h.captureManager.handleMessage(
      {
        target: "service-worker",
        type: "PAGE_MEDIA_SYNC",
        requestId: "sync-1",
        volume: 72,
        rawVolume: 72,
        isMuted: false,
        playbackState: "playing",
        hasControllableMedia: true,
      },
      5,
    );
    expect(syncRes.ok).toBe(true);
    expect((await h.sessionStore.getTabState(5))?.volume).toBe(72);
    expect(
      h.popupMessages.some((m) => m.type === "TAB_STATE_UPDATED" && m.state.tabId === 5 && m.state.volume === 72),
    ).toBe(true);
  });

  it("handles sleeping/hung Edge tabs in probeTab without hanging and supports SW clients fallback", async () => {
    const hungDomAudio = new DomAudioManager({
      executeScript: vi.fn(
        (tabId: number): Promise<import("../../background/dom-audio-manager.ts").DomFrameInjectionResult[]> => {
          if (tabId === 77) {
            return new Promise(() => undefined);
          }
          return Promise.resolve([
            {
              frameId: 0,
              result: {
                mediaCount: 1,
                controllableCount: 1,
                hasPausedByUs: false,
                appliedVolume: 80,
                platformVolume: 80,
                platformMuted: false,
                boostLimited: false,
                playbackState: "playing",
              },
            },
          ]);
        },
      ),
      setTabMuted: vi.fn(async () => undefined),
    });

    const [hungSummary, healthySummary] = await Promise.all([
      hungDomAudio.probeTab(77),
      hungDomAudio.probeTab(88),
    ]);

    expect(hungSummary.mediaCount).toBe(0);
    expect(hungSummary.hasControllableMedia).toBe(false);
    expect(healthySummary.hasControllableMedia).toBe(true);
    expect(healthySummary.platformVolume).toBe(80);

    const prevClients = (globalThis as Record<string, unknown>).clients;
    (globalThis as Record<string, unknown>).clients = {
      matchAll: vi.fn(async () => [{ url: "chrome-extension://test/offscreen.html" }]),
    };
    try {
      const offscreenFallback = new OffscreenManager({
        getContexts: async () => {
          throw new Error("getContexts unsupported");
        },
        getURL: (p) => `chrome-extension://test/${p}`,
      });
      expect(await offscreenFallback.hasOffscreenDocument()).toBe(true);
    } finally {
      if (prevClients === undefined) {
        delete (globalThis as Record<string, unknown>).clients;
      } else {
        (globalThis as Record<string, unknown>).clients = prevClients;
      }
    }
  });
});
