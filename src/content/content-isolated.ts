const SYNC_EVENT = "tabsound:sync-to-ext";

interface PageSyncDetail {
  volume?: number;
  rawVolume?: number;
  isMuted?: boolean;
  playbackState?: "playing" | "paused";
  hasControllableMedia?: boolean;
}

const win = window as unknown as Record<string, boolean | undefined>;
if (!win.__tabSoundIsolatedAttached) {
  win.__tabSoundIsolatedAttached = true;

  window.addEventListener(SYNC_EVENT, (event: Event) => {
    const custom = event as CustomEvent<PageSyncDetail>;
    const detail = custom.detail;
    if (!detail || typeof detail.volume !== "number") {
      return;
    }

    const requestId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `sync-${Date.now()}`;

    void chrome.runtime
      .sendMessage({
        target: "service-worker",
        type: "PAGE_MEDIA_SYNC",
        requestId,
        volume: detail.volume,
        rawVolume: detail.rawVolume ?? detail.volume,
        isMuted: Boolean(detail.isMuted),
        playbackState: detail.playbackState,
        hasControllableMedia: Boolean(detail.hasControllableMedia),
      })
      .catch(() => {
        // Extension context may be reloading or SW sleeping lazily.
      });
  });
}
