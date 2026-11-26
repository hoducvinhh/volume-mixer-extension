import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../controller/App.tsx";
import type { ControllerTransport } from "../../controller/hooks/useTabController.ts";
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

function createMockTransport(initialState: TabAudioState | null) {
  let listener: ((msg: unknown) => void) | null = null;
  let current = initialState;
  const closeWindow = vi.fn();

  const sendMessage = vi.fn(async (msg: ServiceWorkerIncomingMessage) => {
    switch (msg.type) {
      case "GET_CONTROLLER_STATE":
        return okResult(msg.requestId, current);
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
    closeWindow,
    emit: (msg: unknown) => listener?.(msg),
  };
}

describe("Controller UI", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows Starting state without an Enable volume control button", async () => {
    const mock = createMockTransport(createTabState({ status: "STARTING" }));
    render(<App transport={mock.transport} />);

    expect(
      await screen.findByText("Đang khởi tạo điều khiển âm thanh cho tab này..."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /enable/i })).toBeNull();
  });
});
