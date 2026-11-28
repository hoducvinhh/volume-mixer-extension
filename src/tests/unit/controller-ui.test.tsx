import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../controller/App.tsx";
import type { ActiveTabInfo, ControllerTransport } from "../../controller/hooks/useTabController.ts";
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

function createPopupMockTransport(options: {
  activeTab: ActiveTabInfo | null;
  initialServerState?: TabAudioState | null;
  delayStartCapture?: boolean;
}) {
  let listener: ((msg: unknown) => void) | null = null;
  let current: TabAudioState | null = options.initialServerState ?? null;
  let resolveStart: ((val: unknown) => void) | null = null;

  const closeWindow = vi.fn();
  const getMediaStreamId = vi.fn(async (tabId: number) => `sid-${tabId}`);

  const sendMessage = vi.fn(async (msg: ServiceWorkerIncomingMessage) => {
    switch (msg.type) {
      case "GET_TAB_STATE":
        return okResult(msg.requestId, current);
      case "START_POPUP_CAPTURE": {
        if (options.delayStartCapture) {
          await new Promise((resolve) => {
            resolveStart = resolve;
          });
        }
        current = createTabState({
          tabId: msg.tab.tabId,
          title: msg.tab.title,
          url: msg.tab.url,
          volume: 100,
          status: "ACTIVE",
        });
        return okResult(msg.requestId, current);
      }
      case "SET_VOLUME":
        if (!current) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        current = {
          ...current,
          volume: msg.volume,
          isMuted: msg.volume === 0,
          lastNonZeroVolume: msg.volume > 0 ? msg.volume : current.lastNonZeroVolume,
          status: msg.volume === 0 ? "MUTED" : "ACTIVE",
        };
        return okResult(msg.requestId, current);
      case "SET_MUTE":
        if (!current) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        current = {
          ...current,
          volume: msg.muted ? 0 : current.lastNonZeroVolume,
          isMuted: msg.muted,
          status: msg.muted ? "MUTED" : "ACTIVE",
        };
        return okResult(msg.requestId, current);
      case "RESET_VOLUME":
        if (!current) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        current = {
          ...current,
          volume: 100,
          isMuted: false,
          lastNonZeroVolume: 100,
          status: "ACTIVE",
        };
        return okResult(msg.requestId, current);
      case "STOP_CAPTURE":
        if (!current) return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Missing");
        current = { ...current, status: "NOT_ENABLED", volume: 100, isMuted: false };
        return okResult(msg.requestId, current);
      default:
        return okResult(msg.requestId, current);
    }
  });

  const transport: ControllerTransport = {
    getActiveTab: async () => options.activeTab,
    getMediaStreamId,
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
    closeWindow,
    finishStart: () => resolveStart?.(undefined),
    emit: (msg: unknown) => listener?.(msg),
  };
}

describe("Popup Controller UI", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows Starting while capturing unmanaged tab and transitions to Active without Enable button", async () => {
    const mock = createPopupMockTransport({
      activeTab: { id: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
      initialServerState: null,
      delayStartCapture: true,
    });

    render(<App transport={mock.transport} />);

    expect(
      await screen.findByText("Đang khởi tạo điều khiển âm thanh cho tab này..."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /enable/i })).toBeNull();

    await act(async () => {
      mock.finishStart();
    });

    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(mock.getMediaStreamId).toHaveBeenCalledTimes(1);
  });

  it("reuses existing active tab state without requesting a duplicate streamId", async () => {
    const mock = createPopupMockTransport({
      activeTab: { id: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
      initialServerState: createTabState({ volume: 65, lastNonZeroVolume: 65 }),
    });

    render(<App transport={mock.transport} />);
    expect(await screen.findByTestId("volume-readout")).toHaveTextContent("65%");
    expect(mock.getMediaStreamId).not.toHaveBeenCalled();

    // Mute -> 0%, Unmute -> 65%
    fireEvent.click(screen.getByRole("button", { name: /mute tab/i }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout")).toHaveTextContent("0%");
    });
    expect(screen.getByText("Muted")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /unmute tab/i }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout")).toHaveTextContent("65%");
    });

    // Preset 150% -> displays boost note -> Reset 100%
    fireEvent.click(screen.getByRole("button", { name: "Đặt âm lượng 150%" }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout")).toHaveTextContent("150%");
    });
    expect(screen.getByText(/có thể gây méo tiếng/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Reset 100%" }));
    await waitFor(() => {
      expect(screen.getByTestId("volume-readout")).toHaveTextContent("100%");
    });
  });

  it("does not report new volume if engine rejects command", async () => {
    const mock = createPopupMockTransport({
      activeTab: { id: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
      initialServerState: createTabState({ volume: 100 }),
    });
    mock.sendMessage.mockImplementation(async (msg: ServiceWorkerIncomingMessage) => {
      if (msg.type === "GET_TAB_STATE") {
        return okResult(msg.requestId, createTabState({ volume: 100 }));
      }
      return failResult(msg.requestId, "PIPELINE_NOT_FOUND", "Pipeline không tồn tại");
    });

    render(<App transport={mock.transport} />);
    expect(await screen.findByTestId("volume-readout")).toHaveTextContent("100%");

    fireEvent.click(screen.getByRole("button", { name: "Đặt âm lượng 50%" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Pipeline không tồn tại");
    expect(screen.getByTestId("volume-readout")).toHaveTextContent("100%");
  });

  it("blocks unsupported URLs immediately without calling getMediaStreamId", async () => {
    const mock = createPopupMockTransport({
      activeTab: { id: 2, title: "Settings", url: "chrome://settings" },
    });

    render(<App transport={mock.transport} />);

    expect(await screen.findByText("Unsupported")).toBeInTheDocument();
    expect(
      screen.getByText("Trang này không hỗ trợ điều khiển âm lượng bằng TabSound."),
    ).toBeInTheDocument();
    expect(mock.getMediaStreamId).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("transitions to NOT_ENABLED after Stop control, allows re-enable, and closes on Close", async () => {
    const mock = createPopupMockTransport({
      activeTab: { id: 1, title: "YouTube", url: "https://www.youtube.com/watch?v=1" },
      initialServerState: createTabState(),
    });

    render(<App transport={mock.transport} />);
    expect(await screen.findByText("Active")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stop control" }));
    expect(await screen.findByText("Stopped")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Bật lại" }));
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(mock.getMediaStreamId).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Stop control" }));
    expect(await screen.findByText("Stopped")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(mock.closeWindow).toHaveBeenCalledTimes(1);
  });
});
