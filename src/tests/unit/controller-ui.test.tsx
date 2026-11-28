import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../controller/App.tsx";
import type {
  BrowserTabQueryItem,
  ControllerTransport,
} from "../../controller/hooks/useTabController.ts";
import { failResult, okResult, type ServiceWorkerIncomingMessage } from "../../shared/messages.ts";
import type { TabAudioState } from "../../shared/types.ts";

function createTabState(overrides: Partial<TabAudioState> = {}): TabAudioState {
  return {
    tabId: 1,
    title: "YouTube Tutorial",
    url: "https://www.youtube.com/watch?v=123",
    volume: 100,
    isMuted: false,
    lastNonZeroVolume: 100,
    status: "ACTIVE",
    hasAudioTrack: true,
    startedAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function createMixerMockTransport(options: {
  tabs: BrowserTabQueryItem[];
  initialStates?: Record<string, TabAudioState>;
  getMediaStreamIdImpl?: (tabId: number) => Promise<string>;
}) {
  let listener: ((msg: unknown) => void) | null = null;
  const states: Record<string, TabAudioState> = { ...(options.initialStates ?? {}) };

  const closeWindow = vi.fn();
  const focusTab = vi.fn(async () => undefined);
  const getMediaStreamId = vi.fn(
    options.getMediaStreamIdImpl ?? (async (tabId: number) => `sid-${tabId}`),
  );

  const sendMessage = vi.fn(async (msg: ServiceWorkerIncomingMessage) => {
    switch (msg.type) {
      case "GET_ALL_TAB_STATES":
        return okResult(msg.requestId, { ...states });
      case "GET_TAB_STATE":
        return okResult(msg.requestId, states[String(msg.tab.tabId)] ?? null);
      case "START_POPUP_CAPTURE": {
        const created = createTabState({
          tabId: msg.tab.tabId,
          title: msg.tab.title,
          url: msg.tab.url,
          volume: 100,
          status: "ACTIVE",
        });
        states[String(msg.tab.tabId)] = created;
        return okResult(msg.requestId, created);
      }
      case "SET_VOLUME": {
        const cur = states[String(msg.tabId)];
        if (!cur) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        const next: TabAudioState = {
          ...cur,
          volume: msg.volume,
          isMuted: msg.volume === 0,
          lastNonZeroVolume: msg.volume > 0 ? msg.volume : cur.lastNonZeroVolume,
          status: msg.volume === 0 ? "MUTED" : "ACTIVE",
        };
        states[String(msg.tabId)] = next;
        return okResult(msg.requestId, next);
      }
      case "SET_MUTE": {
        const cur = states[String(msg.tabId)];
        if (!cur) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        const next: TabAudioState = {
          ...cur,
          volume: msg.muted ? 0 : cur.lastNonZeroVolume,
          isMuted: msg.muted,
          status: msg.muted ? "MUTED" : "ACTIVE",
        };
        states[String(msg.tabId)] = next;
        return okResult(msg.requestId, next);
      }
      case "RESET_VOLUME": {
        const cur = states[String(msg.tabId)];
        if (!cur) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        const next: TabAudioState = {
          ...cur,
          volume: 100,
          isMuted: false,
          lastNonZeroVolume: 100,
          status: "ACTIVE",
        };
        states[String(msg.tabId)] = next;
        return okResult(msg.requestId, next);
      }
      case "STOP_CAPTURE": {
        delete states[String(msg.tabId)];
        return okResult(
          msg.requestId,
          createTabState({ tabId: msg.tabId, status: "NOT_ENABLED", volume: 100 }),
        );
      }
      default:
        return okResult(msg.requestId, null);
    }
  });

  const transport: ControllerTransport = {
    queryTabs: async () => options.tabs,
    getMediaStreamId,
    focusTab,
    sendMessage: sendMessage as ControllerTransport["sendMessage"],
    addListener: (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    closeWindow,
  };

  return {
    transport,
    sendMessage,
    getMediaStreamId,
    focusTab,
    closeWindow,
    emit: (msg: unknown) => listener?.(msg),
  };
}

describe("Multi-Tab Mixer Popup UI", () => {
  afterEach(() => {
    cleanup();
  });

  it("lists all audio-capable tabs, filters out chrome:// and incognito, and auto-captures audible active tab", async () => {
    const mock = createMixerMockTransport({
      tabs: [
        {
          id: 1,
          index: 0,
          title: "Settings",
          url: "chrome://settings",
          audible: false,
          active: false,
          currentWindow: true,
        },
        {
          id: 2,
          index: 1,
          title: "YouTube Live",
          url: "https://www.youtube.com/watch?v=1",
          audible: true,
          active: true,
          currentWindow: true,
        },
        {
          id: 3,
          index: 2,
          title: "Spotify Web",
          url: "https://open.spotify.com",
          audible: true,
          active: false,
          currentWindow: true,
        },
        {
          id: 4,
          index: 3,
          title: "Google Docs",
          url: "https://docs.google.com/document/d/1",
          audible: false,
          active: false,
          currentWindow: true,
        },
        {
          id: 5,
          index: 4,
          title: "Incognito Tab",
          url: "https://example.com",
          audible: true,
          incognito: true,
        },
      ],
      initialStates: {
        "3": createTabState({
          tabId: 3,
          title: "Spotify Web",
          url: "https://open.spotify.com",
          volume: 65,
          lastNonZeroVolume: 65,
        }),
      },
    });

    render(<App transport={mock.transport} />);

    // Controllable tabs: YouTube Live (2), Spotify Web (3), Google Docs (4). Settings & Incognito excluded.
    expect(await screen.findByText("YouTube Live")).toBeInTheDocument();
    expect(screen.getByText("Spotify Web")).toBeInTheDocument();
    expect(screen.getByText("Google Docs")).toBeInTheDocument();
    expect(screen.queryByText("Settings")).toBeNull();
    expect(screen.queryByText("Incognito Tab")).toBeNull();

    // Active audible tab (2) auto-captured cleanly; already-managed tab (3) keeps 65% without re-capturing.
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout-2")).toHaveTextContent("100%");
    });
    expect(screen.getByTestId("volume-readout-3")).toHaveTextContent("65%");
    expect(mock.getMediaStreamId).toHaveBeenCalledTimes(1);
    expect(mock.getMediaStreamId).toHaveBeenCalledWith(2);

    // Filter to audible/managed tabs hides silent Google Docs tab.
    fireEvent.click(screen.getByRole("tab", { name: /đang phát & chỉnh/i }));
    expect(screen.queryByText("Google Docs")).toBeNull();
    expect(screen.getByText("Spotify Web")).toBeInTheDocument();
  });

  it("controls per-tab mute/unmute, presets, boost warning, reset, and stop independently", async () => {
    const mock = createMixerMockTransport({
      tabs: [
        {
          id: 10,
          index: 0,
          title: "YouTube",
          url: "https://youtube.com",
          audible: true,
          active: true,
          currentWindow: true,
        },
        {
          id: 20,
          index: 1,
          title: "Meet",
          url: "https://meet.google.com",
          audible: true,
          active: false,
          currentWindow: true,
        },
      ],
      initialStates: {
        "10": createTabState({ tabId: 10, title: "YouTube", volume: 65, lastNonZeroVolume: 65 }),
        "20": createTabState({ tabId: 20, title: "Meet", volume: 100, lastNonZeroVolume: 100 }),
      },
    });

    render(<App transport={mock.transport} />);
    expect(await screen.findByTestId("volume-readout-10")).toHaveTextContent("65%");
    expect(screen.getByTestId("volume-readout-20")).toHaveTextContent("100%");

    // Mute YouTube -> 0%, Meet stays 100%.
    fireEvent.click(screen.getByRole("button", { name: "Mute YouTube" }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout-10")).toHaveTextContent("0%");
    });
    expect(screen.getByTestId("volume-readout-20")).toHaveTextContent("100%");

    // Unmute YouTube -> restores 65%.
    fireEvent.click(screen.getByRole("button", { name: /Unmute YouTube/i }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout-10")).toHaveTextContent("65%");
    });

    // Preset 150% -> shows clipping note -> Reset 100%.
    fireEvent.click(screen.getByRole("button", { name: "Đặt YouTube 150%" }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout-10")).toHaveTextContent("150%");
    });
    expect(screen.getByText(/có thể gây méo tiếng/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reset YouTube về 100%" }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout-10")).toHaveTextContent("100%");
    });

    // Stop YouTube returns row to "Bật điều khiển" while Meet keeps running.
    fireEvent.click(screen.getByRole("button", { name: "Dừng điều khiển YouTube" }));
    expect(
      await screen.findByRole("button", { name: "Bật điều khiển âm lượng cho YouTube" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("volume-readout-20")).toHaveTextContent("100%");
  });

  it("offers focus-tab shortcut when Chrome requires activeTab gesture on a background tab", async () => {
    const mock = createMixerMockTransport({
      tabs: [
        {
          id: 7,
          windowId: 99,
          index: 0,
          title: "Background Radio",
          url: "https://radio.example.com",
          audible: true,
          active: false,
          currentWindow: true,
        },
      ],
      getMediaStreamIdImpl: async () => {
        throw new Error("Extension has not been invoked for the current page (see activeTab permission).");
      },
    });

    render(<App transport={mock.transport} />);
    const enableBtn = await screen.findByRole("button", {
      name: "Bật điều khiển âm lượng cho Background Radio",
    });

    fireEvent.click(enableBtn);
    const jumpBtn = await screen.findByRole("button", { name: "Chuyển tới tab để bật" });
    fireEvent.click(jumpBtn);

    expect(mock.focusTab).toHaveBeenCalledWith(7, 99);
  });
});
