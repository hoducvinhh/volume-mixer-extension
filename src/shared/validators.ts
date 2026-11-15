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
