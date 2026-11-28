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

  it("identifies supported vs unsupported URLs and incognito tabs", () => {
    expect(isSupportedTabUrl("https://www.youtube.com/watch?v=abc", false)).toEqual({
      supported: true,
    });
    expect(isSupportedTabUrl("chrome://settings", false)).toEqual({
      supported: false,
      reason: "UNSUPPORTED_URL",
    });
    expect(isSupportedTabUrl("edge://settings", false)).toEqual({
      supported: false,
      reason: "UNSUPPORTED_URL",
    });
    expect(isSupportedTabUrl("chrome-extension://abcdef/index.html", false)).toEqual({
      supported: false,
      reason: "UNSUPPORTED_URL",
    });
    expect(isSupportedTabUrl("https://chromewebstore.google.com/detail/xyz", false)).toEqual({
      supported: false,
      reason: "UNSUPPORTED_URL",
    });
    expect(isSupportedTabUrl("https://example.com", true)).toEqual({
      supported: false,
      reason: "INCOGNITO_UNSUPPORTED",
    });
  });

  it("sanitizes tab URLs to hostname only without query params", () => {
    expect(sanitizeTabUrlForDisplay("https://music.youtube.com/watch?v=secret123")).toBe(
      "music.youtube.com",
    );
    expect(sanitizeTabUrlForDisplay("invalid-url")).toBeUndefined();
  });

  it("validates offscreen and service worker message payloads strictly", () => {
    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "GET_ALL_TAB_STATES",
        requestId: "r-0",
      }),
    ).not.toBeNull();
    expect(
      validateOffscreenMessage({
        target: "offscreen",
        type: "SET_VOLUME",
        requestId: "r-1",
        tabId: 10,
        volume: 150,
      }),
    ).not.toBeNull();

    expect(
      validateOffscreenMessage({
        target: "offscreen",
        type: "SET_VOLUME",
        requestId: "r-2",
        tabId: 10,
        volume: 250,
      }),
    ).toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "GET_TAB_STATE",
        requestId: "r-3",
        tab: { tabId: 5 },
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "START_POPUP_CAPTURE",
        requestId: "r-4",
        tab: { tabId: 5 },
        streamId: "stream-abc",
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "SET_PLAYBACK",
        requestId: "r-6",
        tabId: 5,
        action: "pause",
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "PAGE_MEDIA_SYNC",
        requestId: "r-7",
        volume: 42,
        rawVolume: 42,
        isMuted: false,
        hasControllableMedia: true,
        playbackState: "playing",
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "SET_MUTE",
        requestId: "r-5",
        tabId: 5,
        muted: true,
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "SET_PLAYBACK",
        requestId: "r-6",
        tabId: 5,
        action: "pause",
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "PAGE_MEDIA_SYNC",
        requestId: "r-7",
        volume: 42,
        rawVolume: 42,
        isMuted: false,
        hasControllableMedia: true,
        playbackState: "playing",
      }),
    ).not.toBeNull();

    expect(
      validateServiceWorkerMessage({
        target: "service-worker",
        type: "SET_MUTE",
        requestId: "",
        tabId: 5,
        muted: true,
      }),
    ).toBeNull();
  });

  it("maps error codes to non-empty messages and recoverability", () => {
    expect(getErrorInfo("UNSUPPORTED_URL").recoverable).toBe(false);
    expect(getErrorInfo("STREAM_ID_FAILED").recoverable).toBe(true);
    expect(getErrorInfo("AUDIO_CONTEXT_SUSPENDED").message.length).toBeGreaterThan(10);
  });
});
