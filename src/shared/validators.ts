import {
  MAX_VOLUME,
  MIN_VOLUME,
  UNSUPPORTED_STORE_PREFIXES,
  UNSUPPORTED_URL_PREFIXES,
} from "./constants.ts";
import type { ErrorCode } from "./errors.ts";
import type { OffscreenCommandMessage, ServiceWorkerIncomingMessage } from "./messages.ts";

export function isValidTabId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function isValidVolume(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MIN_VOLUME &&
    value <= MAX_VOLUME
  );
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isSupportedTabUrl(
  url?: string,
  incognito?: boolean,
): { supported: boolean; reason?: ErrorCode } {
  if (incognito) {
    return { supported: false, reason: "INCOGNITO_UNSUPPORTED" };
  }
  if (!url || url.trim().length === 0) {
    return { supported: false, reason: "UNSUPPORTED_URL" };
  }

  const normalized = url.trim().toLowerCase();
  for (const prefix of UNSUPPORTED_URL_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return { supported: false, reason: "UNSUPPORTED_URL" };
    }
  }
  for (const prefix of UNSUPPORTED_STORE_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return { supported: false, reason: "UNSUPPORTED_URL" };
    }
  }

  return { supported: true };
}

/**
 * Extracts a clean origin/host label for display, omitting sensitive query params/tokens.
 */
export function sanitizeTabUrlForDisplay(url?: string): string | undefined {
  if (!url) {
    return undefined;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.hostname;
    }
    if (parsed.protocol === "file:") {
      return "Local file";
    }
    return parsed.protocol.replace(":", "");
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidTabMetadata(value: unknown): boolean {
  return isPlainObject(value) && isValidTabId(value.tabId);
}

export function validateOffscreenMessage(raw: unknown): OffscreenCommandMessage | null {
  if (!isPlainObject(raw) || raw.target !== "offscreen" || !isNonEmptyString(raw.requestId)) {
    return null;
  }

  switch (raw.type) {
    case "START_CAPTURE":
      if (
        isValidTabId(raw.tabId) &&
        isNonEmptyString(raw.streamId) &&
        isValidVolume(raw.initialVolume)
      ) {
        return raw as unknown as OffscreenCommandMessage;
      }
      return null;
    case "SET_VOLUME":
      if (isValidTabId(raw.tabId) && isValidVolume(raw.volume)) {
        return raw as unknown as OffscreenCommandMessage;
      }
      return null;
    case "SET_MUTE":
      if (isValidTabId(raw.tabId) && typeof raw.muted === "boolean") {
        return raw as unknown as OffscreenCommandMessage;
      }
      return null;
    case "RESET_VOLUME":
    case "STOP_CAPTURE":
    case "RESUME_AUDIO_CONTEXT":
      if (isValidTabId(raw.tabId)) {
        return raw as unknown as OffscreenCommandMessage;
      }
      return null;
    case "GET_PIPELINE_STATUS":
      if (raw.tabId === undefined || isValidTabId(raw.tabId)) {
        return raw as unknown as OffscreenCommandMessage;
      }
      return null;
    default:
      return null;
  }
}

export function validateServiceWorkerMessage(raw: unknown): ServiceWorkerIncomingMessage | null {
  if (!isPlainObject(raw) || raw.target !== "service-worker" || !isNonEmptyString(raw.requestId)) {
    return null;
  }

  switch (raw.type) {
    case "GET_ALL_TAB_STATES":
      if (
        raw.probeTabIds === undefined ||
        (Array.isArray(raw.probeTabIds) && raw.probeTabIds.every(isValidTabId))
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "GET_TAB_STATE":
      if (isValidTabMetadata(raw.tab)) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "START_POPUP_CAPTURE":
      if (isValidTabMetadata(raw.tab) && isNonEmptyString(raw.streamId)) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "SET_VOLUME":
      if (
        isValidTabId(raw.tabId) &&
        isValidVolume(raw.volume) &&
        (raw.tab === undefined || isValidTabMetadata(raw.tab))
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "SET_MUTE":
      if (
        isValidTabId(raw.tabId) &&
        typeof raw.muted === "boolean" &&
        (raw.tab === undefined || isValidTabMetadata(raw.tab))
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "RESET_VOLUME":
      if (
        isValidTabId(raw.tabId) &&
        (raw.tab === undefined || isValidTabMetadata(raw.tab))
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "SET_PLAYBACK":
      if (
        isValidTabId(raw.tabId) &&
        (raw.action === "play" || raw.action === "pause") &&
        (raw.tab === undefined || isValidTabMetadata(raw.tab))
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "STOP_CAPTURE":
    case "RESUME_AUDIO_CONTEXT":
    case "PIPELINE_ENDED":
      if (isValidTabId(raw.tabId)) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "PAGE_MEDIA_SYNC":
      if (
        isValidVolume(raw.volume) &&
        isValidVolume(raw.rawVolume) &&
        typeof raw.isMuted === "boolean" &&
        typeof raw.hasControllableMedia === "boolean" &&
        (raw.playbackState === undefined ||
          raw.playbackState === "playing" ||
          raw.playbackState === "paused")
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "CAPTURE_STARTED":
      if (isPlainObject(raw.pipeline) && isValidTabId(raw.pipeline.tabId)) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    case "CAPTURE_FAILED":
      if (
        isValidTabId(raw.tabId) &&
        isNonEmptyString(raw.errorCode) &&
        isNonEmptyString(raw.message)
      ) {
        return raw as unknown as ServiceWorkerIncomingMessage;
      }
      return null;
    default:
      return null;
  }
}
