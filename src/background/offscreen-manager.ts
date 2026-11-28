import { OFFSCREEN_DOCUMENT_PATH } from "../shared/constants.ts";
import { TabSoundError, toErrorInfo } from "../shared/errors.ts";
import {
  createRequestId,
  failResult,
  type CommandResult,
  type OffscreenCommandMessage,
} from "../shared/messages.ts";
import type { PipelineStatusInfo } from "../shared/types.ts";

export interface OffscreenApi {
  getContexts: (filter: chrome.runtime.ContextFilter) => Promise<chrome.runtime.ExtensionContext[]>;
  getURL: (path: string) => string;
  createDocument: (parameters: chrome.offscreen.CreateParameters) => Promise<void>;
  closeDocument: () => Promise<void>;
  sendMessage: <T>(message: OffscreenCommandMessage) => Promise<CommandResult<T>>;
}

function defaultOffscreenApi(): OffscreenApi {
  return {
    getContexts: (filter) => chrome.runtime.getContexts(filter),
    getURL: (path) => chrome.runtime.getURL(path),
    createDocument: (params) => chrome.offscreen.createDocument(params),
    closeDocument: () => chrome.offscreen.closeDocument(),
    sendMessage: (message) => chrome.runtime.sendMessage(message),
  };
}

export class OffscreenManager {
  private readonly api: OffscreenApi;
  private creatingPromise: Promise<void> | null = null;

  constructor(api?: Partial<OffscreenApi>) {
    const defaults = defaultOffscreenApi();
    this.api = {
      getContexts: api?.getContexts ?? defaults.getContexts,
      getURL: api?.getURL ?? defaults.getURL,
      createDocument: api?.createDocument ?? defaults.createDocument,
      closeDocument: api?.closeDocument ?? defaults.closeDocument,
      sendMessage: api?.sendMessage ?? defaults.sendMessage,
    };
  }

  async hasOffscreenDocument(): Promise<boolean> {
    const offscreenUrl = this.api.getURL(OFFSCREEN_DOCUMENT_PATH);
    if (typeof this.api.getContexts === "function") {
      try {
        const contexts = await this.api.getContexts({
          contextTypes: ["OFFSCREEN_DOCUMENT"],
          documentUrls: [offscreenUrl],
        });
        return contexts.length > 0;
      } catch {
        // Fallback to ServiceWorkerGlobalScope clients lookup if getContexts is unavailable.
      }
    }

    const swClients = (
      globalThis as unknown as {
        clients?: { matchAll: (opts: { includeUncontrolled?: boolean; type?: string }) => Promise<Array<{ url: string }>> };
      }
    ).clients;
    if (swClients && typeof swClients.matchAll === "function") {
      try {
        const matched = await swClients.matchAll({ includeUncontrolled: true, type: "window" });
        return matched.some((c) => c.url === offscreenUrl);
      } catch {
        return false;
      }
    }

    return false;
  }

  async ensureDocument(): Promise<void> {
    if (await this.hasOffscreenDocument()) {
      return;
    }

    if (this.creatingPromise) {
      return this.creatingPromise;
    }

    this.creatingPromise = (async () => {
      try {
        if (await this.hasOffscreenDocument()) {
          return;
        }
        await this.api.createDocument({
          url: OFFSCREEN_DOCUMENT_PATH,
          reasons: ["USER_MEDIA"],
          justification: "Process captured tab audio and apply per-tab volume controls.",
        });
      } catch (error) {
        const info = toErrorInfo(error, "OFFSCREEN_CREATE_FAILED");
        throw new TabSoundError("OFFSCREEN_CREATE_FAILED", info.message);
      } finally {
        this.creatingPromise = null;
      }
    })();

    return this.creatingPromise;
  }

  async sendCommand<T>(message: OffscreenCommandMessage): Promise<CommandResult<T>> {
    try {
      const response = await this.api.sendMessage<T>(message);
      if (!response || typeof response !== "object" || typeof response.ok !== "boolean") {
        return failResult(
          message.requestId,
          "OFFSCREEN_CREATE_FAILED",
          "Audio engine không phản hồi hợp lệ.",
        );
      }
      return response;
    } catch (error) {
      const info = toErrorInfo(error, "OFFSCREEN_CREATE_FAILED");
      return failResult(message.requestId, info.code, info.message);
    }
  }

  async getPipelineStatus(tabId: number): Promise<PipelineStatusInfo | null>;
  async getPipelineStatus(): Promise<PipelineStatusInfo[]>;
  async getPipelineStatus(
    tabId?: number,
  ): Promise<PipelineStatusInfo | PipelineStatusInfo[] | null> {
    if (!(await this.hasOffscreenDocument())) {
      return tabId === undefined ? [] : null;
    }

    const result = await this.sendCommand<PipelineStatusInfo | PipelineStatusInfo[] | null>({
      target: "offscreen",
      type: "GET_PIPELINE_STATUS",
      requestId: createRequestId(),
      tabId,
    });

    if (!result.ok) {
      return tabId === undefined ? [] : null;
    }
    return result.data;
  }

  async closeIfIdle(): Promise<boolean> {
    if (!(await this.hasOffscreenDocument())) {
      return false;
    }

    const pipelines = await this.getPipelineStatus();
    if (pipelines.length > 0) {
      return false;
    }

    try {
      await this.api.closeDocument();
      return true;
    } catch {
      return false;
    }
  }
}
