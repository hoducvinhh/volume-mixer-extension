import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  failSetVolumeWith?: { code: "DOM_MEDIA_NOT_FOUND"; message: string };
}) {
  let listener: ((msg: unknown) => void) | null = null;
  const states: Record<string, TabAudioState> = { ...(options.initialStates ?? {}) };

  const closeWindow = vi.fn();
  const focusTab = vi.fn(async () => undefined);
  const getMediaStreamId = vi.fn(async (tabId: number) => `sid-${tabId}`);

  const sendMessage = vi.fn(async (msg: ServiceWorkerIncomingMessage) => {
    switch (msg.type) {
      case "GET_ALL_TAB_STATES": {
        const out = { ...states };
        for (const tabId of msg.probeTabIds ?? []) {
          const t = options.tabs.find((x) => x.id === tabId);
          if (t?.audible && !out[String(tabId)]) {
            out[String(tabId)] = createTabState({
              tabId,
              title: t.title,
              url: t.url,
              status: "NOT_ENABLED",
              hasControllableMedia: true,
              playbackState: "playing",
            });
          }
        }
        return okResult(msg.requestId, out);
      }
      case "GET_TAB_STATE":
        return okResult(msg.requestId, states[String(msg.tab.tabId)] ?? null);
      case "START_POPUP_CAPTURE": {
        const created = createTabState({
          tabId: msg.tab.tabId,
          title: msg.tab.title,
          url: msg.tab.url,
          volume: 100,
          controlMode: "tabCapture",
          status: "ACTIVE",
        });
        states[String(msg.tab.tabId)] = created;
        return okResult(msg.requestId, created);
      }
      case "SET_VOLUME": {
        if (options.failSetVolumeWith) {
          return failResult(
            msg.requestId,
            options.failSetVolumeWith.code,
            options.failSetVolumeWith.message,
          );
        }
        const cur = states[String(msg.tabId)];
        const next: TabAudioState = createTabState({
          ...(cur ?? {}),
          tabId: msg.tabId,
          title: msg.tab?.title ?? cur?.title ?? `Tab #${msg.tabId}`,
          url: msg.tab?.url ?? cur?.url,
          volume: msg.volume,
          isMuted: msg.volume === 0,
          lastNonZeroVolume:
            msg.volume > 0 ? msg.volume : (cur?.lastNonZeroVolume ?? 100),
          status: msg.volume === 0 ? "MUTED" : "ACTIVE",
          controlMode: cur?.controlMode ?? "dom",
        });
        states[String(msg.tabId)] = next;
        return okResult(msg.requestId, next);
      }
      case "SET_MUTE": {
        const cur = states[String(msg.tabId)];
        const lastNonZero = cur?.lastNonZeroVolume ?? 100;
        const next: TabAudioState = createTabState({
          ...(cur ?? {}),
          tabId: msg.tabId,
          title: msg.tab?.title ?? cur?.title ?? `Tab #${msg.tabId}`,
          volume: msg.muted ? 0 : lastNonZero,
          isMuted: msg.muted,
          lastNonZeroVolume:
            cur && cur.volume > 0 ? cur.volume : lastNonZero,
          status: msg.muted ? "MUTED" : "ACTIVE",
          controlMode: cur?.controlMode ?? "dom",
        });
        states[String(msg.tabId)] = next;
        return okResult(msg.requestId, next);
      }
      case "RESET_VOLUME": {
        const cur = states[String(msg.tabId)];
        const next: TabAudioState = createTabState({
          ...(cur ?? {}),
          tabId: msg.tabId,
          title: msg.tab?.title ?? cur?.title ?? `Tab #${msg.tabId}`,
          volume: 100,
          isMuted: false,
          lastNonZeroVolume: 100,
          status: "ACTIVE",
        });
        states[String(msg.tabId)] = next;
        return okResult(msg.requestId, next);
      }
      case "SET_PLAYBACK": {
        const cur = states[String(msg.tabId)];
        const next: TabAudioState = createTabState({
          ...(cur ?? {}),
          tabId: msg.tabId,
          title: msg.tab?.title ?? cur?.title ?? `Tab #${msg.tabId}`,
          volume: cur?.volume ?? 100,
          isMuted: cur?.isMuted ?? false,
          status: cur?.status ?? "NOT_ENABLED",
          playbackState: msg.action === "pause" ? "paused" : "playing",
        });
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

  it("shows only tabs with running/paused media by default, allows switching to all tabs, and controls background tab without switching", async () => {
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
          title: "Google Docs",
          url: "https://docs.google.com/document/d/1",
          audible: false,
          active: true,
          currentWindow: true,
        },
        {
          id: 3,
          index: 2,
          title: "Background Meet",
          url: "https://meet.google.com/abc",
          audible: true,
          active: false,
          currentWindow: true,
        },
        {
          id: 4,
          index: 3,
          title: "Incognito Tab",
          url: "https://example.com",
          audible: true,
          incognito: true,
        },
      ],
    });

    render(<App transport={mock.transport} />);

    // Default filter shows only tabs with running/paused media (Background Meet); Docs hidden until "Tất cả tab".
    expect(await screen.findByText("Background Meet")).toBeInTheDocument();
    expect(screen.queryByText("Google Docs")).toBeNull();
    expect(screen.queryByText("Settings")).toBeNull();
    expect(screen.queryByText("Incognito Tab")).toBeNull();

    // Switching to "Tất cả tab" reveals Google Docs with playback button disabled (no running/paused media).
    fireEvent.click(screen.getByRole("tab", { name: /Tất cả tab/i }));
    expect(screen.getByText("Google Docs")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Phát Google Docs" })).toBeDisabled();

    fireEvent.click(screen.getByRole("tab", { name: /Đang chạy \/ tạm dừng/i }));
    expect(screen.queryByText("Google Docs")).toBeNull();

    // Drag slider directly on unmanaged background tab (3) without switching tabs!
    const slider = screen.getByRole("slider", { name: "Âm lượng Background Meet" });
    fireEvent.change(slider, { target: { value: "40" } });

    await waitFor(() => {
      expect(screen.getByTestId("volume-readout-3")).toHaveTextContent("40%");
    });
    expect(mock.focusTab).not.toHaveBeenCalled();
    expect(mock.getMediaStreamId).not.toHaveBeenCalled();

    // Pause and resume background tab directly from the popup.
    fireEvent.click(screen.getByRole("button", { name: "Tạm dừng Background Meet" }));
    expect(await screen.findByRole("button", { name: "Phát Background Meet" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Phát Background Meet" }));
    expect(await screen.findByRole("button", { name: "Tạm dừng Background Meet" })).toBeInTheDocument();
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

    // Stop YouTube returns row to "Sẵn sàng" while Meet keeps running.
    fireEvent.click(screen.getByRole("button", { name: "Dừng điều khiển YouTube" }));
    expect(await screen.findByText("Sẵn sàng")).toBeInTheDocument();
    expect(screen.getByTestId("volume-readout-20")).toHaveTextContent("100%");

    // Platform -> Extension live sync event updates popup readout immediately.
    act(() => {
      mock.emit({
        target: "controller",
        type: "TAB_STATE_UPDATED",
        requestId: "sync-ui",
        state: createTabState({
          tabId: 20,
          title: "Meet",
          volume: 28,
          lastNonZeroVolume: 28,
          status: "ACTIVE",
        }),
      });
    });
    expect(await screen.findByTestId("volume-readout-20")).toHaveTextContent("28%");
  });

  it("offers Mute tab and optional TabCapture jump when a background tab uses raw Web Audio without media tags", async () => {
    const mock = createMixerMockTransport({
      tabs: [
        {
          id: 7,
          windowId: 99,
          index: 0,
          title: "Web Audio Game",
          url: "https://game.example.com",
          audible: true,
          active: false,
          currentWindow: true,
        },
      ],
      failSetVolumeWith: {
        code: "DOM_MEDIA_NOT_FOUND",
        message: "Chưa phát hiện thẻ video/audio chuẩn trên tab nền này.",
      },
    });

    render(<App transport={mock.transport} />);
    const slider = await screen.findByRole("slider", { name: "Âm lượng Web Audio Game" });
    fireEvent.change(slider, { target: { value: "50" } });

    expect(
      await screen.findByText("Chưa phát hiện thẻ video/audio chuẩn trên tab nền này."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mute tab" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Mở tab để TabCapture" }));
    expect(mock.focusTab).toHaveBeenCalledWith(7, 99);
  });

  it("skips Edge sleeping/discarded tabs when building probeTabIds", async () => {
    const mock = createMixerMockTransport({
      tabs: [
        {
          id: 11,
          windowId: 1,
          index: 0,
          title: "Active Video",
          url: "https://www.youtube.com/watch?v=abc",
          audible: true,
          active: true,
          discarded: false,
          currentWindow: true,
        },
        {
          id: 12,
          windowId: 1,
          index: 1,
          title: "Sleeping Edge Tab",
          url: "https://www.youtube.com/watch?v=sleep",
          audible: false,
          active: false,
          discarded: true,
          currentWindow: true,
        },
      ],
    });

    render(<App transport={mock.transport} />);
    await screen.findByTestId("tab-item-11");

    const initCall = mock.sendMessage.mock.calls.find(
      (call) => call[0]?.type === "GET_ALL_TAB_STATES",
    )?.[0] as { probeTabIds?: number[] } | undefined;
    expect(initCall?.probeTabIds).toEqual([11]);
  });
});
