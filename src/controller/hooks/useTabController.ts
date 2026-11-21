import { useCallback, useEffect, useRef, useState } from "react";
import {
  createRequestId,
  type CommandResult,
  type ControllerIncomingMessage,
  type ServiceWorkerIncomingMessage,
} from "../../shared/messages.ts";
import type { TabAudioState } from "../../shared/types.ts";

export interface ControllerTransport {
  sendMessage: <T>(message: ServiceWorkerIncomingMessage) => Promise<CommandResult<T>>;
  addListener: (listener: (message: unknown) => void) => () => void;
  closeWindow: () => void;
}

function createDefaultTransport(): ControllerTransport {
  return {
    sendMessage: (message) => chrome.runtime.sendMessage(message),
    addListener: (listener) => {
      const wrapped = (raw: unknown) => {
        listener(raw);
      };
      chrome.runtime.onMessage.addListener(wrapped);
      return () => {
        chrome.runtime.onMessage.removeListener(wrapped);
      };
    },
    closeWindow: () => {
      window.close();
    },
  };
}

function getInitialTabIdFromLocation(): number | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("tabId");
  if (!raw) {
    return undefined;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function isControllerMessage(raw: unknown): raw is ControllerIncomingMessage {
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const msg = raw as { target?: unknown; type?: unknown };
  return (
    msg.target === "controller" &&
    (msg.type === "SELECT_TAB" || msg.type === "TAB_STATE_UPDATED")
  );
}

