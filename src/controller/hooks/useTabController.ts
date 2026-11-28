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
  discarded?: boolean;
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
      const [normalTabs, currentWin, activeCurrentTabs] = await Promise.all([
        chrome.tabs.query({ windowType: "normal" }).catch(() => chrome.tabs.query({})),
        chrome.windows.getCurrent().catch(() => undefined),
        chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
      ]);
      const allTabs = normalTabs.length > 0 ? normalTabs : await chrome.tabs.query({});
      const fallbackWin =
        currentWin?.id !== undefined && currentWin.type === "normal"
          ? currentWin
          : await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
      const focusedWindowId = activeCurrentTabs[0]?.windowId ?? fallbackWin?.id;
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
        discarded: Boolean(t.discarded),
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
      const handleUpdated = (_tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo) => {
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

function toMeta(tab: BrowserTabQueryItem & { id: number }): TabMetadata {
  return {
    tabId: tab.id,
    title: tab.title,
    url: tab.url ?? tab.pendingUrl,
    faviconUrl: tab.favIconUrl,
  };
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

function isMediaTabRecord(r: BrowserTabRecord): boolean {
  return (
    r.audible ||
    r.state.hasControllableMedia === true ||
    r.state.status === "ACTIVE" ||
    r.state.status === "MUTED" ||
    r.state.status === "STARTING" ||
    r.state.status === "ERROR" ||
    r.state.playbackState === "playing" ||
    r.state.playbackState === "paused"
  );
}

function sortRecords(a: BrowserTabRecord, b: BrowserTabRecord): number {
  const rank = (r: BrowserTabRecord): number => {
    if (r.state.status === "ACTIVE" || r.state.status === "MUTED") return 0;
    if (r.state.status === "STARTING" || r.state.status === "ERROR") return 1;
    if (r.audible || r.state.hasControllableMedia || r.state.playbackState !== undefined) return 2;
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
  setPlayback: (tabId: number, action: "play" | "pause") => Promise<void>;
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
  const [filterMode, setFilterMode] = useState<TabFilterMode>("audible");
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

  const getTabMetaById = useCallback((tabId: number): TabMetadata => {
    const found = browserTabsRef.current.find((t) => t.id === tabId);
    if (found && isValidTabId(found.id)) {
      return toMeta(found as BrowserTabQueryItem & { id: number });
    }
    return { tabId };
  }, []);

  const startTabCapture = useCallback(
    async (tab: BrowserTabQueryItem & { id: number }): Promise<boolean> => {
      const meta = toMeta(tab);
      const transport = transportRef.current;

      setTabBusy(meta.tabId, true);
      upsertLocalState(makeDefaultState(meta, { status: "STARTING", controlMode: "tabCapture" }));

      try {
        let streamId: string;
        try {
          streamId = await transport.getMediaStreamId(meta.tabId);
        } catch (error) {
          if (!mountedRef.current) return false;
          const info = toErrorInfo(error, "STREAM_ID_FAILED");
          upsertLocalState(
            makeDefaultState(meta, {
              status: "ERROR",
              errorCode: info.code,
              errorMessage: info.message,
            }),
          );
          return false;
        }

        const startRes = await transport.sendMessage<TabAudioState>({
          target: "service-worker",
          type: "START_POPUP_CAPTURE",
          requestId: createRequestId(),
          tab: meta,
          streamId,
        });

        if (!mountedRef.current) return false;

        if (startRes.ok) {
          upsertLocalState(startRes.data);
          return true;
        }

        upsertLocalState(
          makeDefaultState(meta, {
            status: "ERROR",
            errorCode: startRes.errorCode,
            errorMessage: startRes.message,
          }),
        );
        return false;
      } finally {
        if (mountedRef.current) {
          setTabBusy(meta.tabId, false);
        }
      }
    },
    [setTabBusy, upsertLocalState],
  );

  const enableTabInternal = useCallback(
    async (tab: BrowserTabQueryItem & { id: number }) => {
      const isCurrentActive = Boolean(tab.active) && tab.currentWindow !== false;
      if (isCurrentActive) {
        const captured = await startTabCapture(tab);
        if (captured) {
          return;
        }
      }

      // For background tabs (or fallback), activate DOM volume control directly without switching tabs.
      const meta = toMeta(tab);
      setTabBusy(meta.tabId, true);
      try {
        const res = await transportRef.current.sendMessage<TabAudioState>({
          target: "service-worker",
          type: "SET_VOLUME",
          requestId: createRequestId(),
          tabId: meta.tabId,
          volume: DEFAULT_VOLUME,
          tab: meta,
        });
        if (!mountedRef.current) return;
        if (res.ok) {
          setCommandError(null);
          upsertLocalState(res.data);
        } else {
          upsertLocalState(
            makeDefaultState(meta, {
              status: "ERROR",
              errorCode: res.errorCode,
              errorMessage: res.message,
            }),
          );
        }
      } finally {
        if (mountedRef.current) {
          setTabBusy(meta.tabId, false);
        }
      }
    },
    [setTabBusy, startTabCapture, upsertLocalState],
  );

  const refreshData = useCallback(async () => {
    const transport = transportRef.current;
    const queriedTabs = await transport.queryTabs();
    const probeTabIds = queriedTabs
      .filter((t) => {
        if (!isValidTabId(t.id) || t.discarded) return false;
        const url = t.url ?? t.pendingUrl;
        if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return false;
        return isSupportedTabUrl(url, t.incognito).supported;
      })
      .map((t) => t.id as number);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const reqId = createRequestId();
    const statesRes = await Promise.race([
      transport.sendMessage<Record<string, TabAudioState>>({
        target: "service-worker",
        type: "GET_ALL_TAB_STATES",
        requestId: reqId,
        probeTabIds,
      }),
      new Promise<CommandResult<Record<string, TabAudioState>>>((resolve) => {
        timeoutHandle = setTimeout(() => {
          resolve({
            ok: true,
            requestId: reqId,
            data: {},
          });
        }, 3500);
      }),
    ]).finally(() => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    });

    if (!mountedRef.current) {
      return {
        queriedTabs: [] as BrowserTabQueryItem[],
        serverStates: {} as Record<string, TabAudioState>,
      };
    }

    setBrowserTabs(queriedTabs);

    const serverStates = statesRes.ok && statesRes.data ? statesRes.data : {};
    setStatesByTab((prev) => {
      const merged: Record<string, TabAudioState> = { ...serverStates };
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
      if (
        next.status === "NOT_ENABLED" &&
        !next.hasControllableMedia &&
        next.playbackState === undefined
      ) {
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

        if (!autoCapturedRef.current) {
          autoCapturedRef.current = true;
          const activeAudibleTab = queriedTabs.find((tab) => {
            if (!isValidTabId(tab.id)) return false;
            const isCurrent = Boolean(tab.active) && tab.currentWindow !== false;
            if (!isCurrent || !tab.audible) return false;
            const urlCheck = isSupportedTabUrl(tab.url ?? tab.pendingUrl, tab.incognito);
            if (!urlCheck.supported) return false;
            const existing = serverStates[String(tab.id)];
            // Only auto-start tabCapture when tab uses raw Web Audio without controllable DOM media,
            // so YouTube/Facebook/TikTok keep native 2-way slider sync without fullscreen restrictions.
            if (existing?.hasControllableMedia) return false;
            return !existing || existing.status === "NOT_ENABLED";
          });

          if (activeAudibleTab && isValidTabId(activeAudibleTab.id)) {
            void startTabCapture(activeAudibleTab as BrowserTabQueryItem & { id: number });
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
  }, [refreshData, startTabCapture, upsertLocalState]);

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
        const meta = getTabMetaById(tabId);
        const result = await transportRef.current.sendMessage<TabAudioState>({
          target: "service-worker",
          type: "SET_VOLUME",
          requestId: createRequestId(),
          tabId,
          volume: nextVolume,
          tab: meta,
        });
        if (!mountedRef.current) {
          return;
        }
        if (result.ok) {
          setCommandError(null);
          upsertLocalState(result.data);
        } else {
          // If this tab is the active tab and has no <video>/<audio> tags, fall back to tabCapture.
          const targetTab = browserTabsRef.current.find((t) => t.id === tabId);
          const isCurrentActive =
            Boolean(targetTab?.active) && targetTab?.currentWindow !== false;
          if (result.errorCode === "DOM_MEDIA_NOT_FOUND" && isCurrentActive && targetTab) {
            const ok = await startTabCapture(
              targetTab as BrowserTabQueryItem & { id: number },
            );
            if (ok) {
              const retryRes = await transportRef.current.sendMessage<TabAudioState>({
                target: "service-worker",
                type: "SET_VOLUME",
                requestId: createRequestId(),
                tabId,
                volume: nextVolume,
                tab: meta,
              });
              if (retryRes.ok && mountedRef.current) {
                upsertLocalState(retryRes.data);
                return;
              }
            }
          }

          upsertLocalState(
            makeDefaultState(meta, {
              status: "ERROR",
              errorCode: result.errorCode,
              errorMessage: result.message,
            }),
          );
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
    [getTabMetaById, startTabCapture, upsertLocalState],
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
          const meta = getTabMetaById(tabId);
          upsertLocalState(
            makeDefaultState(meta, {
              status: "ERROR",
              errorCode: result.errorCode,
              errorMessage: result.message,
            }),
          );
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
    [getTabMetaById, setTabBusy, upsertLocalState],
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
        tab: getTabMetaById(tabId),
      });
    },
    [getTabMetaById, runTabAction],
  );

  const setPlayback = useCallback(
    async (tabId: number, action: "play" | "pause") => {
      await runTabAction(tabId, {
        target: "service-worker",
        type: "SET_PLAYBACK",
        requestId: createRequestId(),
        tabId,
        action,
        tab: getTabMetaById(tabId),
      });
    },
    [getTabMetaById, runTabAction],
  );

  const resetVolume = useCallback(
    async (tabId: number) => {
      queuedVolumeByTabRef.current.delete(tabId);
      await runTabAction(tabId, {
        target: "service-worker",
        type: "RESET_VOLUME",
        requestId: createRequestId(),
        tabId,
        tab: getTabMetaById(tabId),
      });
    },
    [getTabMetaById, runTabAction],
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
        false,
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
    () => tabs.filter(isMediaTabRecord).length,
    [tabs],
  );

  const filteredTabs = useMemo(() => {
    if (filterMode === "audible") {
      return tabs.filter(isMediaTabRecord);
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
    setPlayback,
    resetVolume,
    stopCapture,
    resumeAudioContext,
    clearTabError,
    focusTab,
    closeController,
  };
}
