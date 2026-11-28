import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_VOLUME } from "../../shared/constants.ts";
import { getErrorInfo, toErrorInfo } from "../../shared/errors.ts";
import {
  createRequestId,
  type CommandResult,
  type ControllerIncomingMessage,
  type ServiceWorkerIncomingMessage,
} from "../../shared/messages.ts";
import type { TabAudioState, TabMetadata } from "../../shared/types.ts";
import { isSupportedTabUrl, isValidTabId } from "../../shared/validators.ts";

export interface ActiveTabInfo {
  id?: number;
  title?: string;
  url?: string;
  favIconUrl?: string;
  incognito?: boolean;
}

export interface ControllerTransport {
  getActiveTab: () => Promise<ActiveTabInfo | null>;
  getMediaStreamId: (tabId: number) => Promise<string>;
  sendMessage: <T>(message: ServiceWorkerIncomingMessage) => Promise<CommandResult<T>>;
  addListener: (listener: (message: unknown) => void) => () => void;
  closeWindow: () => void;
}

function createDefaultTransport(): ControllerTransport {
  return {
    getActiveTab: async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      return tabs[0] ?? null;
    },
    getMediaStreamId: (tabId) =>
      new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
          const lastErr = chrome.runtime.lastError;
          if (lastErr) {
            reject(new Error(lastErr.message));
            return;
          }
          if (!streamId) {
            reject(new Error("Empty media stream ID returned by tabCapture."));
            return;
          }
          resolve(streamId);
        });
      }),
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

function isControllerMessage(raw: unknown): raw is ControllerIncomingMessage {
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const msg = raw as { target?: unknown; type?: unknown };
  return msg.target === "controller" && msg.type === "TAB_STATE_UPDATED";
}

function buildMeta(tab: ActiveTabInfo & { id: number }): TabMetadata {
  return {
    tabId: tab.id,
    title: tab.title,
    url: tab.url,
    faviconUrl: tab.favIconUrl,
  };
}

function makeTransientState(
  meta: TabMetadata,
  overrides: Partial<TabAudioState> & Pick<TabAudioState, "status">,
): TabAudioState {
  const now = Date.now();
  return {
    tabId: meta.tabId,
    title: meta.title,
    url: meta.url,
    faviconUrl: meta.faviconUrl,
    volume: DEFAULT_VOLUME,
    isMuted: false,
    lastNonZeroVolume: DEFAULT_VOLUME,
    startedAt: now,
    updatedAt: now,
    ...overrides,
  };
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

  const activeTabRef = useRef<(ActiveTabInfo & { id: number }) | null>(null);
  const mountedRef = useRef(true);
  const volumeInFlightRef = useRef(false);
  const queuedVolumeRef = useRef<{ tabId: number; volume: number } | null>(null);

  const captureTab = useCallback(async (tab: ActiveTabInfo & { id: number }) => {
    const meta = buildMeta(tab);
    const transport = transportRef.current;

    setState(makeTransientState(meta, { status: "STARTING" }));
    setIsLoading(false);

    let streamId: string;
    try {
      streamId = await transport.getMediaStreamId(meta.tabId);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      const info = toErrorInfo(error, "STREAM_ID_FAILED");
      setState(
        makeTransientState(meta, {
          status: "ERROR",
          errorCode: info.code,
          errorMessage: info.message,
        }),
      );
      return;
    }

    const startRes = await transport.sendMessage<TabAudioState>({
      target: "service-worker",
      type: "START_POPUP_CAPTURE",
      requestId: createRequestId(),
      tab: meta,
      streamId,
    });

    if (!mountedRef.current) {
      return;
    }

    if (startRes.ok) {
      setCommandError(null);
      setState(startRes.data);
    } else {
      setState(
        makeTransientState(meta, {
          status: "ERROR",
          errorCode: startRes.errorCode,
          errorMessage: startRes.message,
        }),
      );
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const transport = transportRef.current;

    const unsubscribe = transport.addListener((raw) => {
      if (!mountedRef.current || !isControllerMessage(raw)) {
        return;
      }
      if (activeTabRef.current && raw.state.tabId === activeTabRef.current.id) {
        setState(raw.state);
        setIsLoading(false);
      }
    });

    const initPopup = async () => {
      try {
        const activeTab = await transport.getActiveTab();
        if (!mountedRef.current) {
          return;
        }
        if (!activeTab || !isValidTabId(activeTab.id)) {
          setIsLoading(false);
          return;
        }

        const verifiedTab = activeTab as ActiveTabInfo & { id: number };
        activeTabRef.current = verifiedTab;
        const meta = buildMeta(verifiedTab);

        const urlCheck = isSupportedTabUrl(verifiedTab.url, verifiedTab.incognito);
        if (!urlCheck.supported) {
          const info = getErrorInfo(urlCheck.reason ?? "UNSUPPORTED_URL");
          setState(
            makeTransientState(meta, {
              status: "UNSUPPORTED",
              errorCode: info.code,
              errorMessage: info.message,
            }),
          );
          setIsLoading(false);
          return;
        }

        const existingRes = await transport.sendMessage<TabAudioState | null>({
          target: "service-worker",
          type: "GET_TAB_STATE",
          requestId: createRequestId(),
          tab: meta,
        });

        if (!mountedRef.current) {
          return;
        }

        if (existingRes.ok && existingRes.data) {
          setState(existingRes.data);
          setIsLoading(false);
          return;
        }

        await captureTab(verifiedTab);
      } catch {
        if (mountedRef.current) {
          setCommandError("Không thể kết nối tới TabSound service worker.");
          setIsLoading(false);
        }
      }
    };

    void initPopup();

    return () => {
      mountedRef.current = false;
      unsubscribe();
    };
  }, [captureTab]);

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

      if (!mountedRef.current) {
        return;
      }

      if (result.ok) {
        setCommandError(null);
        if (activeTabRef.current?.id === result.data.tabId) {
          setState(result.data);
        }
      } else {
        setCommandError(result.message);
      }
    } catch {
      if (mountedRef.current) {
        setCommandError("Không thể cập nhật âm lượng.");
      }
    } finally {
      volumeInFlightRef.current = false;
      if (queuedVolumeRef.current !== null) {
        void flushVolumeQueue();
      }
    }
  }, []);

  const setVolume = useCallback(
    (volume: number) => {
      const tabId = activeTabRef.current?.id;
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
      if (!mountedRef.current) {
        return;
      }
      if (result.ok) {
        if (result.data && activeTabRef.current?.id === result.data.tabId) {
          setState(result.data);
        }
      } else {
        setCommandError(result.message);
      }
    } catch {
      if (mountedRef.current) {
        setCommandError("Không thể thực hiện thao tác. Hãy thử lại.");
      }
    } finally {
      if (mountedRef.current) {
        setIsBusy(false);
      }
    }
  }, []);

  const setMute = useCallback(
    async (muted: boolean) => {
      const tabId = activeTabRef.current?.id;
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
    const tabId = activeTabRef.current?.id;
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
    const tabId = activeTabRef.current?.id;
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
    const tab = activeTabRef.current;
    if (!tab) {
      return;
    }
    setIsBusy(true);
    setCommandError(null);
    try {
      await captureTab(tab);
    } finally {
      if (mountedRef.current) {
        setIsBusy(false);
      }
    }
  }, [captureTab]);

  const resumeAudioContext = useCallback(async () => {
    const tabId = activeTabRef.current?.id;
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
