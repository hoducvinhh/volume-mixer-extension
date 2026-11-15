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

