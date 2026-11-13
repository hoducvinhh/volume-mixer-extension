export const MIN_VOLUME = 0;
export const MAX_VOLUME = 200;
export const DEFAULT_VOLUME = 100;
export const VOLUME_STEP = 1;

export const VOLUME_PRESETS = [0, 25, 50, 75, 100, 150] as const;

/** Time constant (seconds) for smooth GainNode transitions without clicks/pops. */
export const GAIN_SMOOTH_TIME_CONSTANT_SEC = 0.015;

export const CONTROLLER_WINDOW_WIDTH = 380;
export const CONTROLLER_WINDOW_HEIGHT = 420;

export const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
export const CONTROLLER_PAGE_PATH = "controller/index.html";

export const STORAGE_KEYS = {
  TAB_AUDIO_STATES: "tabAudioStates",
  CONTROLLER_WINDOW_ID: "controllerWindowId",
  SELECTED_TAB_ID: "selectedTabId",
} as const;

export const UNSUPPORTED_URL_PREFIXES = [
  "chrome://",
  "edge://",
  "chrome-extension://",
  "extension://",
  "about:",
  "view-source:",
  "devtools://",
  "data:",
  "javascript:",
] as const;

export const UNSUPPORTED_STORE_PREFIXES = [
  "https://chrome.google.com/webstore",
  "https://chromewebstore.google.com",
  "https://microsoftedge.microsoft.com/addons",
] as const;
