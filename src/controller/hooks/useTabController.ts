import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_VOLUME } from "../../shared/constants.ts";
import { toErrorInfo } from "../../shared/errors.ts";
import {
  createRequestId,
  type CommandResult,
  type ControllerIncomingMessage,
  type ServiceWorkerIncomingMessage,
} from "../../shared/messages.ts";
import type { TabAudioState, TabMetadata } from "../../shared/types.ts";
import { isSupportedTabUrl, isValidTabId } from "../../shared/validators.ts";

export interface BrowserTabQueryItem {
  id?: number;
  windowId?: number;
  index?: number;
  title?: string;
  url?: string;
  pendingUrl?: string;
  favIconUrl?: string;
  audible?: boolean;
  active?: boolean;
  incognito?: boolean;
  currentWindow?: boolean;
}

export interface BrowserTabRecord {
  tabId: number;
  windowId?: number;
  index: number;
  title?: string;
  url?: string;
  faviconUrl?: string;
  audible: boolean;
  active: boolean;
  isCurrentWindowActive: boolean;
  state: TabAudioState;
}

export type TabFilterMode = "all" | "audible";

export interface ControllerTransport {
  queryTabs: () => Promise<BrowserTabQueryItem[]>;
  getMediaStreamId: (tabId: number) => Promise<string>;
  focusTab: (tabId: number, windowId?: number) => Promise<void>;
  sendMessage: <T>(message: ServiceWorkerIncomingMessage) => Promise<CommandResult<T>>;
  addListener: (listener: (message: unknown) => void) => () => void;
  addTabEventsListener?: (onChange: () => void) => () => void;
  closeWindow: () => void;
}

function createDefaultTransport(): ControllerTransport {
  return {
    queryTabs: async () => {
      const [allTabs, currentWin] = await Promise.all([
        chrome.tabs.query({}),
        chrome.windows.getLastFocused().catch(() => undefined),
      ]);
      const focusedWindowId = currentWin?.id;
      return allTabs.map((t) => ({
        id: t.id,
        windowId: t.windowId,
        index: t.index,
        title: t.title,
        url: t.url,
        pendingUrl: t.pendingUrl,
        favIconUrl: t.favIconUrl,
        audible: Boolean(t.audible),
        active: Boolean(t.active),
        incognito: Boolean(t.incognito),
        currentWindow: focusedWindowId !== undefined && t.windowId === focusedWindowId,
      }));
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
    focusTab: async (tabId, windowId) => {
      if (windowId !== undefined) {
        await chrome.windows.update(windowId, { focused: true }).catch(() => undefined);
      }
      await chrome.tabs.update(tabId, { active: true });
      window.close();
    },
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
    addTabEventsListener: (onChange) => {
      const handleUpdated = (
        _tabId: number,
        changeInfo: chrome.tabs.OnUpdatedInfo,
      ) => {
        if (
          changeInfo.audible !== undefined ||
          changeInfo.title !== undefined ||
          changeInfo.url !== undefined ||
          changeInfo.favIconUrl !== undefined
        ) {
          onChange();
        }
      };
      const handleRemoved = () => onChange();
      const handleCreated = () => onChange();

      chrome.tabs.onUpdated.addListener(handleUpdated);
      chrome.tabs.onRemoved.addListener(handleRemoved);
      chrome.tabs.onCreated.addListener(handleCreated);
      return () => {
        chrome.tabs.onUpdated.removeListener(handleUpdated);
        chrome.tabs.onRemoved.removeListener(handleRemoved);
        chrome.tabs.onCreated.removeListener(handleCreated);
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

function makeDefaultState(meta: TabMetadata, overrides?: Partial<TabAudioState>): TabAudioState {
  const now = Date.now();
  return {
    tabId: meta.tabId,
    title: meta.title,
    url: meta.url,
    faviconUrl: meta.faviconUrl,
    volume: DEFAULT_VOLUME,
    isMuted: false,
    lastNonZeroVolume: DEFAULT_VOLUME,
    status: "NOT_ENABLED",
    startedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function isManagedStatus(status: TabAudioState["status"]): boolean {
  return status === "ACTIVE" || status === "MUTED" || status === "STARTING" || status === "ERROR";
}

function sortRecords(a: BrowserTabRecord, b: BrowserTabRecord): number {
  const rank = (r: BrowserTabRecord): number => {
    if (r.state.status === "ACTIVE" || r.state.status === "MUTED") return 0;
    if (r.state.status === "STARTING" || r.state.status === "ERROR") return 1;
    if (r.audible) return 2;
    if (r.isCurrentWindowActive) return 3;
    return 4;
  };

  const diff = rank(a) - rank(b);
  if (diff !== 0) {
    return diff;
  }
  if (a.audible !== b.audible) {
    return a.audible ? -1 : 1;
  }
  if (a.isCurrentWindowActive !== b.isCurrentWindowActive) {
    return a.isCurrentWindowActive ? -1 : 1;
  }
  return a.index - b.index;
}

export interface MultiTabControllerResult {
  tabs: BrowserTabRecord[];
  filteredTabs: BrowserTabRecord[];
  filterMode: TabFilterMode;
  setFilterMode: (mode: TabFilterMode) => void;
  managedCount: number;
  audibleCount: number;
  isLoading: boolean;
  busyTabIds: ReadonlySet<number>;
  commandError: string | null;
  enableTab: (tabId: number) => Promise<void>;
  setVolume: (tabId: number, volume: number) => void;
  setMute: (tabId: number, muted: boolean) => Promise<void>;
  resetVolume: (tabId: number) => Promise<void>;
  stopCapture: (tabId: number) => Promise<void>;
  resumeAudioContext: (tabId: number) => Promise<void>;
  clearTabError: (tabId: number) => void;
  focusTab: (tabId: number, windowId?: number) => Promise<void>;
  closeController: () => void;
}

export function useTabController(customTransport?: ControllerTransport): MultiTabControllerResult {
  const transportRef = useRef<ControllerTransport>(customTransport ?? createDefaultTransport());
  const [browserTabs, setBrowserTabs] = useState<BrowserTabQueryItem[]>([]);
  const [statesByTab, setStatesByTab] = useState<Record<string, TabAudioState>>({});
  const [filterMode, setFilterMode] = useState<TabFilterMode>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [busyTabIds, setBusyTabIds] = useState<Set<number>>(new Set());
  const [commandError, setCommandError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const statesRef = useRef(statesByTab);
  statesRef.current = statesByTab;
  const browserTabsRef = useRef(browserTabs);
  browserTabsRef.current = browserTabs;

  const volumeInFlightTabsRef = useRef<Set<number>>(new Set());
  const queuedVolumeByTabRef = useRef<Map<number, number>>(new Map());
  const autoCapturedRef = useRef(false);

  const setTabBusy = useCallback((tabId: number, busy: boolean) => {
    setBusyTabIds((prev) => {
      const next = new Set(prev);
      if (busy) {
        next.add(tabId);
      } else {
        next.delete(tabId);
      }
      return next;
    });
  }, []);

  const upsertLocalState = useCallback((nextState: TabAudioState) => {
    setStatesByTab((prev) => ({
      ...prev,
      [String(nextState.tabId)]: nextState,
    }));
  }, []);

  const enableTabInternal = useCallback(
    async (tab: BrowserTabQueryItem & { id: number }) => {
      const tabId = tab.id;
      const meta: TabMetadata = {
        tabId,
        title: tab.title,
        url: tab.url ?? tab.pendingUrl,
        faviconUrl: tab.favIconUrl,
      };

      setTabBusy(tabId, true);
      setCommandError(null);
      upsertLocalState(makeDefaultState(meta, { status: "STARTING" }));

      try {
        let streamId: string;
        try {
          streamId = await transportRef.current.getMediaStreamId(tabId);
        } catch (error) {
          if (!mountedRef.current) {
            return;
          }
          const info = toErrorInfo(error, "STREAM_ID_FAILED");
          upsertLocalState(
            makeDefaultState(meta, {
              status: "ERROR",
              errorCode: info.code,
              errorMessage: info.message,
            }),
          );
          return;
        }

        const startRes = await transportRef.current.sendMessage<TabAudioState>({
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
          upsertLocalState(startRes.data);
        } else {
          upsertLocalState(
            makeDefaultState(meta, {
              status: "ERROR",
              errorCode: startRes.errorCode,
              errorMessage: startRes.message,
            }),
          );
        }
      } finally {
        if (mountedRef.current) {
          setTabBusy(tabId, false);
        }
      }
    },
    [setTabBusy, upsertLocalState],
  );

  const refreshData = useCallback(async () => {
    const transport = transportRef.current;
    const [queriedTabs, statesRes] = await Promise.all([
      transport.queryTabs(),
      transport.sendMessage<Record<string, TabAudioState>>({
        target: "service-worker",
        type: "GET_ALL_TAB_STATES",
        requestId: createRequestId(),
      }),
    ]);

    if (!mountedRef.current) {
      return { queriedTabs: [] as BrowserTabQueryItem[], serverStates: {} as Record<string, TabAudioState> };
    }

    setBrowserTabs(queriedTabs);

    const serverStates = statesRes.ok && statesRes.data ? statesRes.data : {};
    setStatesByTab((prev) => {
      const merged: Record<string, TabAudioState> = { ...serverStates };
      // Preserve transient local ERROR / STARTING states for tabs not yet confirmed by SW.
      for (const [key, localState] of Object.entries(prev)) {
        if (!merged[key] && (localState.status === "ERROR" || localState.status === "STARTING")) {
          merged[key] = localState;
        }
      }
      return merged;
    });

    if (!statesRes.ok) {
      setCommandError(statesRes.message);
    }

    return { queriedTabs, serverStates };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const transport = transportRef.current;

    const unsubscribeMessages = transport.addListener((raw) => {
      if (!mountedRef.current || !isControllerMessage(raw)) {
        return;
      }
      const next = raw.state;
      if (next.status === "NOT_ENABLED") {
        setStatesByTab((prev) => {
          const copy = { ...prev };
          delete copy[String(next.tabId)];
          return copy;
        });
      } else {
        upsertLocalState(next);
      }
    });

    const unsubscribeTabs = transport.addTabEventsListener?.(() => {
      void refreshData();
    });

    const init = async () => {
      try {
        const { queriedTabs, serverStates } = await refreshData();
        if (!mountedRef.current) {
          return;
        }

        // Auto-capture the active tab on open if it is currently playing audio and unmanaged.
        if (!autoCapturedRef.current) {
          autoCapturedRef.current = true;
          const activeAudibleTab = queriedTabs.find((tab) => {
            if (!isValidTabId(tab.id)) return false;
            const isCurrent = tab.currentWindow ? tab.active : tab.active;
            if (!isCurrent || !tab.audible) return false;
            const urlCheck = isSupportedTabUrl(tab.url ?? tab.pendingUrl, tab.incognito);
            if (!urlCheck.supported) return false;
            const existing = serverStates[String(tab.id)];
            return !existing || existing.status === "NOT_ENABLED";
          });

          if (activeAudibleTab && isValidTabId(activeAudibleTab.id)) {
            void enableTabInternal(activeAudibleTab as BrowserTabQueryItem & { id: number });
          }
        }
      } catch {
        if (mountedRef.current) {
          setCommandError("Không thể tải danh sách tab từ trình duyệt.");
        }
      } finally {
        if (mountedRef.current) {
          setIsLoading(false);
        }
      }
    };

    void init();

    return () => {
      mountedRef.current = false;
      unsubscribeMessages();
      unsubscribeTabs?.();
    };
  }, [enableTabInternal, refreshData, upsertLocalState]);

  const flushVolumeForTab = useCallback(
    async (tabId: number) => {
      if (volumeInFlightTabsRef.current.has(tabId)) {
        return;
      }
      const nextVolume = queuedVolumeByTabRef.current.get(tabId);
      if (nextVolume === undefined) {
        return;
      }
      queuedVolumeByTabRef.current.delete(tabId);
      volumeInFlightTabsRef.current.add(tabId);

      try {
        const result = await transportRef.current.sendMessage<TabAudioState>({
          target: "service-worker",
          type: "SET_VOLUME",
          requestId: createRequestId(),
          tabId,
          volume: nextVolume,
        });
        if (!mountedRef.current) {
          return;
        }
        if (result.ok) {
          setCommandError(null);
          upsertLocalState(result.data);
        } else {
          setCommandError(result.message);
        }
      } catch {
        if (mountedRef.current) {
          setCommandError("Không thể cập nhật âm lượng.");
        }
      } finally {
        volumeInFlightTabsRef.current.delete(tabId);
        if (queuedVolumeByTabRef.current.has(tabId)) {
          void flushVolumeForTab(tabId);
        }
      }
    },
    [upsertLocalState],
  );

  const setVolume = useCallback(
    (tabId: number, volume: number) => {
      queuedVolumeByTabRef.current.set(tabId, volume);
      void flushVolumeForTab(tabId);
    },
    [flushVolumeForTab],
  );

  const runTabAction = useCallback(
    async (tabId: number, message: ServiceWorkerIncomingMessage, deleteOnSuccess = false) => {
      setTabBusy(tabId, true);
      setCommandError(null);
      try {
        const result = await transportRef.current.sendMessage<TabAudioState | null>(message);
        if (!mountedRef.current) {
          return;
        }
        if (result.ok) {
          if (deleteOnSuccess) {
            setStatesByTab((prev) => {
              const copy = { ...prev };
              delete copy[String(tabId)];
              return copy;
            });
          } else if (result.data) {
            upsertLocalState(result.data);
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
          setTabBusy(tabId, false);
        }
      }
    },
    [setTabBusy, upsertLocalState],
  );

  const setMute = useCallback(
    async (tabId: number, muted: boolean) => {
      queuedVolumeByTabRef.current.delete(tabId);
      await runTabAction(tabId, {
        target: "service-worker",
        type: "SET_MUTE",
        requestId: createRequestId(),
        tabId,
        muted,
      });
    },
    [runTabAction],
  );

  const resetVolume = useCallback(
    async (tabId: number) => {
      queuedVolumeByTabRef.current.delete(tabId);
      await runTabAction(tabId, {
        target: "service-worker",
        type: "RESET_VOLUME",
        requestId: createRequestId(),
        tabId,
      });
    },
    [runTabAction],
  );

  const stopCapture = useCallback(
    async (tabId: number) => {
      queuedVolumeByTabRef.current.delete(tabId);
      await runTabAction(
        tabId,
        {
          target: "service-worker",
          type: "STOP_CAPTURE",
          requestId: createRequestId(),
          tabId,
        },
        true,
      );
    },
    [runTabAction],
  );

  const resumeAudioContext = useCallback(
    async (tabId: number) => {
      await runTabAction(tabId, {
        target: "service-worker",
        type: "RESUME_AUDIO_CONTEXT",
        requestId: createRequestId(),
        tabId,
      });
    },
    [runTabAction],
  );

  const enableTab = useCallback(
    async (tabId: number) => {
      const target = browserTabsRef.current.find((t) => t.id === tabId);
      if (!target || !isValidTabId(target.id)) {
        return;
      }
      await enableTabInternal(target as BrowserTabQueryItem & { id: number });
    },
    [enableTabInternal],
  );

  const clearTabError = useCallback((tabId: number) => {
    setStatesByTab((prev) => {
      const copy = { ...prev };
      delete copy[String(tabId)];
      return copy;
    });
  }, []);

  const focusTab = useCallback(async (tabId: number, windowId?: number) => {
    await transportRef.current.focusTab(tabId, windowId);
  }, []);

  const closeController = useCallback(() => {
    transportRef.current.closeWindow();
  }, []);

  const tabs = useMemo(() => {
    const list: BrowserTabRecord[] = [];
    for (const tab of browserTabs) {
      if (!isValidTabId(tab.id)) {
        continue;
      }
      const tabUrl = tab.url ?? tab.pendingUrl;
      const storedState = statesByTab[String(tab.id)];
      const urlCheck = isSupportedTabUrl(tabUrl, tab.incognito);

      if (!urlCheck.supported && !storedState) {
        continue;
      }

      const state =
        storedState ??
        makeDefaultState({
          tabId: tab.id,
          title: tab.title,
          url: tabUrl,
          faviconUrl: tab.favIconUrl,
        });

      list.push({
        tabId: tab.id,
        windowId: tab.windowId,
        index: tab.index ?? 0,
        title: tab.title ?? state.title,
        url: tabUrl ?? state.url,
        faviconUrl: tab.favIconUrl ?? state.faviconUrl,
        audible: Boolean(tab.audible),
        active: Boolean(tab.active),
        isCurrentWindowActive: Boolean(tab.active) && tab.currentWindow !== false,
        state: {
          ...state,
          title: tab.title ?? state.title,
          url: tabUrl ?? state.url,
          faviconUrl: tab.favIconUrl ?? state.faviconUrl,
        },
      });
    }

    list.sort(sortRecords);
    return list;
  }, [browserTabs, statesByTab]);

  const managedCount = useMemo(
    () =>
      tabs.filter((t) => t.state.status === "ACTIVE" || t.state.status === "MUTED").length,
    [tabs],
  );

  const audibleCount = useMemo(
    () => tabs.filter((t) => t.audible || isManagedStatus(t.state.status)).length,
    [tabs],
  );

  const filteredTabs = useMemo(() => {
    if (filterMode === "audible") {
      return tabs.filter((t) => t.audible || isManagedStatus(t.state.status));
    }
    return tabs;
  }, [filterMode, tabs]);

  return {
    tabs,
    filteredTabs,
    filterMode,
    setFilterMode,
    managedCount,
    audibleCount,
    isLoading,
    busyTabIds,
    commandError,
    enableTab,
    setVolume,
    setMute,
    resetVolume,
    stopCapture,
    resumeAudioContext,
    clearTabError,
    focusTab,
    closeController,
  };
}
