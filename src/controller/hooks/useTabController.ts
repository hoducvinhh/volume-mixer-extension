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

export interface TabControllerResult {
  state: TabAudioState | null;
  isLoading: boolean;
  isBusy: boolean;
  commandError: string | null;
  setVolume: (volume: number) => void;
  setMute: (muted: boolean) => Promise<void>;
  resetVolume: () => Promise<void>;
  stopCapture: () => Promise<void>;
  retryCapture: () => Promise<void>;
  resumeAudioContext: () => Promise<void>;
  closeController: () => void;
}

export function useTabController(customTransport?: ControllerTransport): TabControllerResult {
  const transportRef = useRef<ControllerTransport>(customTransport ?? createDefaultTransport());
  const [state, setState] = useState<TabAudioState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);

  const activeTabIdRef = useRef<number | undefined>(getInitialTabIdFromLocation());
  const volumeInFlightRef = useRef(false);
  const queuedVolumeRef = useRef<{ tabId: number; volume: number } | null>(null);

  useEffect(() => {
    activeTabIdRef.current = state?.tabId ?? getInitialTabIdFromLocation();
  }, [state?.tabId]);

  useEffect(() => {
    let mounted = true;
    const transport = transportRef.current;

    const unsubscribe = transport.addListener((raw) => {
      if (!mounted || !isControllerMessage(raw)) {
        return;
      }
      if (raw.type === "SELECT_TAB") {
        activeTabIdRef.current = raw.tabId;
        queuedVolumeRef.current = null;
        setCommandError(null);
        setState(raw.state);
        setIsLoading(false);
        return;
      }
      if (raw.type === "TAB_STATE_UPDATED") {
        if (
          activeTabIdRef.current === undefined ||
          raw.state.tabId === activeTabIdRef.current
        ) {
          activeTabIdRef.current = raw.state.tabId;
          setState(raw.state);
          setIsLoading(false);
        }
      }
    });

    const loadInitial = async () => {
      try {
        const result = await transport.sendMessage<TabAudioState | null>({
          target: "service-worker",
          type: "GET_CONTROLLER_STATE",
          requestId: createRequestId(),
          tabId: activeTabIdRef.current,
        });
        if (!mounted) {
          return;
        }
        if (result.ok && result.data) {
          activeTabIdRef.current = result.data.tabId;
          setState(result.data);
        } else if (!result.ok) {
          setCommandError(result.message);
        }
      } catch {
        if (mounted) {
          setCommandError("Không thể kết nối tới TabSound service worker.");
        }
      } finally {
        if (mounted) {
          setIsLoading(false);
        }
      }
    };

    void loadInitial();

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const flushVolumeQueue = useCallback(async () => {
    if (volumeInFlightRef.current) {
      return;
    }

    const next = queuedVolumeRef.current;
    if (!next) {
      return;
    }
    queuedVolumeRef.current = null;
    volumeInFlightRef.current = true;

    try {
      const result = await transportRef.current.sendMessage<TabAudioState>({
        target: "service-worker",
        type: "SET_VOLUME",
        requestId: createRequestId(),
        tabId: next.tabId,
        volume: next.volume,
      });

      if (result.ok) {
        setCommandError(null);
        if (activeTabIdRef.current === result.data.tabId) {
          setState(result.data);
        }
      } else {
        setCommandError(result.message);
      }
    } catch {
      setCommandError("Không thể cập nhật âm lượng.");
    } finally {
      volumeInFlightRef.current = false;
      if (queuedVolumeRef.current !== null) {
        void flushVolumeQueue();
      }
    }
  }, []);

  const setVolume = useCallback(
    (volume: number) => {
      const tabId = activeTabIdRef.current;
      if (tabId === undefined) {
        return;
      }
      queuedVolumeRef.current = { tabId, volume };
      void flushVolumeQueue();
    },
    [flushVolumeQueue],
  );

  const runAction = useCallback(async (message: ServiceWorkerIncomingMessage) => {
    setIsBusy(true);
    setCommandError(null);
    try {
      const result = await transportRef.current.sendMessage<TabAudioState | null>(message);
      if (result.ok) {
        if (result.data && (activeTabIdRef.current === undefined || result.data.tabId === activeTabIdRef.current)) {
          setState(result.data);
        }
      } else {
        setCommandError(result.message);
      }
    } catch {
      setCommandError("Không thể thực hiện thao tác. Hãy thử lại.");
    } finally {
      setIsBusy(false);
    }
  }, []);

  const setMute = useCallback(
    async (muted: boolean) => {
      const tabId = activeTabIdRef.current;
      if (tabId === undefined) {
        return;
      }
      queuedVolumeRef.current = null;
      await runAction({
        target: "service-worker",
        type: "SET_MUTE",
        requestId: createRequestId(),
        tabId,
        muted,
      });
    },
    [runAction],
  );

  const resetVolume = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    if (tabId === undefined) {
      return;
    }
    queuedVolumeRef.current = null;
    await runAction({
      target: "service-worker",
      type: "RESET_VOLUME",
      requestId: createRequestId(),
      tabId,
    });
  }, [runAction]);

  const stopCapture = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    if (tabId === undefined) {
      return;
    }
    queuedVolumeRef.current = null;
    await runAction({
      target: "service-worker",
      type: "STOP_CAPTURE",
      requestId: createRequestId(),
      tabId,
    });
  }, [runAction]);

  const retryCapture = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    if (tabId === undefined) {
      return;
    }
    await runAction({
      target: "service-worker",
      type: "RETRY_CAPTURE",
      requestId: createRequestId(),
      tabId,
    });
  }, [runAction]);

  const resumeAudioContext = useCallback(async () => {
    const tabId = activeTabIdRef.current;
    if (tabId === undefined) {
      return;
    }
    await runAction({
      target: "service-worker",
      type: "RESUME_AUDIO_CONTEXT",
      requestId: createRequestId(),
      tabId,
    });
  }, [runAction]);

  const closeController = useCallback(() => {
    transportRef.current.closeWindow();
  }, []);

  return {
    state,
    isLoading,
    isBusy,
    commandError,
    setVolume,
    setMute,
    resetVolume,
    stopCapture,
    retryCapture,
    resumeAudioContext,
    closeController,
  };
}
