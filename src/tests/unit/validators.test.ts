import { describe, expect, it } from "vitest";
import { getErrorInfo } from "../../shared/errors.ts";
import {
  isSupportedTabUrl,
  isValidTabId,
  isValidVolume,
  sanitizeTabUrlForDisplay,
  validateOffscreenMessage,
  validateServiceWorkerMessage,
} from "../../shared/validators.ts";

describe("validators and error catalog", () => {
  it("validates tabId and volume bounds", () => {
    expect(isValidTabId(0)).toBe(true);
    expect(isValidTabId(42)).toBe(true);
    expect(isValidTabId(-1)).toBe(false);
    expect(isValidTabId(1.5)).toBe(false);
    expect(isValidTabId("42")).toBe(false);

    expect(isValidVolume(0)).toBe(true);
    expect(isValidVolume(200)).toBe(true);
    expect(isValidVolume(-1)).toBe(false);
    expect(isValidVolume(201)).toBe(false);
    expect(isValidVolume(Number.NaN)).toBe(false);
  });
});
