import { useState } from "react";
import { MAX_VOLUME, MIN_VOLUME, VOLUME_PRESETS, VOLUME_STEP } from "../../shared/constants.ts";
import { ERROR_CATALOG } from "../../shared/errors.ts";
import { sanitizeTabUrlForDisplay } from "../../shared/validators.ts";
import type { BrowserTabRecord } from "../hooks/useTabController.ts";
import { StatusBadge } from "./StatusBadge.tsx";

interface TabMixerItemProps {
  record: BrowserTabRecord;
  isBusy: boolean;
  onEnable: (tabId: number) => void;
  onVolumeChange: (tabId: number, volume: number) => void;
  onToggleMute: (tabId: number, nextMuted: boolean) => void;
  onTogglePlayback: (tabId: number, action: "play" | "pause") => void;
  onReset: (tabId: number) => void;
  onStop: (tabId: number) => void;
  onResumeAudio: (tabId: number) => void;
  onClearError: (tabId: number) => void;
  onFocusTab: (tabId: number, windowId?: number) => void;
}

export function TabMixerItem({
  record,
  isBusy,
  onEnable,
  onVolumeChange,
  onToggleMute,
  onTogglePlayback,
  onReset,
  onStop,
  onResumeAudio,
  onClearError,
  onFocusTab,
}: TabMixerItemProps) {
  const [faviconFailed, setFaviconFailed] = useState(false);
  const { tabId, windowId, title, url, faviconUrl, audible, isCurrentWindowActive, state } = record;
  const host = sanitizeTabUrlForDisplay(url);
  const displayTitle = title && title.trim().length > 0 ? title : host ?? `Tab #${tabId}`;
  const showFavicon =
    Boolean(faviconUrl) &&
    !faviconFailed &&
    !faviconUrl?.startsWith("chrome://") &&
    !faviconUrl?.startsWith("edge://");

  const isManaged = state.status === "ACTIVE" || state.status === "MUTED";
  const showMixerControls = isManaged || state.status === "NOT_ENABLED";
  const effectivePercent = state.isMuted ? 0 : state.volume;
  const fillRatio = ((effectivePercent - MIN_VOLUME) / (MAX_VOLUME - MIN_VOLUME)) * 100;
  const effectivelyMuted = state.isMuted || state.volume === 0;
  const isPlaying =
    state.playbackState !== undefined ? state.playbackState === "playing" : audible;
  const canTogglePlayback =
    audible ||
    state.hasControllableMedia === true ||
    state.playbackState !== undefined;
  const isBoosted = isManaged && !state.isMuted && state.volume > 100;

  const needsInvocation =
    state.status === "ERROR" && state.errorCode === "BACKGROUND_TAB_NEEDS_INVOCATION";
  const isDomNotFound = state.status === "ERROR" && state.errorCode === "DOM_MEDIA_NOT_FOUND";
  const isPlayBlocked = state.status === "ERROR" && state.errorCode === "PLAYBACK_BLOCKED";
  const isSuspended = state.status === "ERROR" && state.errorCode === "AUDIO_CONTEXT_SUSPENDED";
  const isRecoverable =
    state.status === "ERROR" &&
    (state.errorCode ? ERROR_CATALOG[state.errorCode].recoverable : true);

  return (
    <article
      className={`mixer-item ${isManaged ? "mixer-item--managed" : ""}`}
      data-testid={`tab-item-${tabId}`}
    >
      <div className="mixer-item-header">
        <div className="tab-favicon-wrap" aria-hidden="true">
          {showFavicon ? (
            <img
              className="tab-favicon"
              src={faviconUrl}
              alt=""
              onError={() => setFaviconFailed(true)}
            />
          ) : (
            <svg className="tab-favicon-fallback" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M2.8 8h10.4M8 2.5c1.8 1.6 1.8 9.4 0 11M8 2.5c-1.8 1.6-1.8 9.4 0 11"
                stroke="currentColor"
                strokeWidth="1.2"
              />
            </svg>
          )}
        </div>

        <div className="tab-meta">
          <div className="tab-title" title={displayTitle}>
            {displayTitle}
          </div>
          <div className="tab-subline">
            {host && <span className="tab-host">{host}</span>}
            {audible && (
              <span className="audio-pill" title="Tab đang phát âm thanh">
                <span className="audio-dot" aria-hidden="true" />
                Đang phát
              </span>
            )}
            {!audible && state.playbackState === "paused" && (
              <span className="paused-pill" title="Media đang tạm dừng">
                Tạm dừng
              </span>
            )}
            {isCurrentWindowActive && <span className="current-pill">Tab hiện tại</span>}
          </div>
        </div>

        <div className="mixer-item-status">
          {state.status !== "NOT_ENABLED" ? (
            <StatusBadge status={state.status} />
          ) : (
            <span className="idle-chip">Sẵn sàng</span>
          )}
        </div>
      </div>

      {state.status === "STARTING" && (
        <div className="item-inline-status" role="status">
          <span className="mini-spinner" aria-hidden="true" />
          <span>Đang khởi tạo điều khiển âm thanh cho tab này...</span>
        </div>
      )}

      {showMixerControls && (
        <div className="mixer-controls">
          <div className="mixer-slider-row">
            <button
              type="button"
              disabled={isBusy || !canTogglePlayback}
              className={`icon-ctrl-btn ${isPlaying ? "icon-ctrl-btn--playing" : ""}`}
              aria-pressed={isPlaying}
              aria-label={isPlaying ? `Tạm dừng ${displayTitle}` : `Phát ${displayTitle}`}
              title={
                !canTogglePlayback
                  ? "Không có video/audio đang chạy hoặc tạm dừng"
                  : isPlaying
                    ? "Tạm dừng (Pause)"
                    : "Phát (Play)"
              }
              onClick={() => onTogglePlayback(tabId, isPlaying ? "pause" : "play")}
            >
              {isPlaying ? (
                <svg className="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="4" y="3" width="3" height="10" rx="0.8" fill="currentColor" />
                  <rect x="9" y="3" width="3" height="10" rx="0.8" fill="currentColor" />
                </svg>
              ) : (
                <svg className="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M4.5 3.2 12.8 8l-8.3 4.8V3.2Z" fill="currentColor" />
                </svg>
              )}
            </button>

            <button
              type="button"
              disabled={isBusy}
              className={`icon-mute-btn ${effectivelyMuted ? "icon-mute-btn--muted" : ""}`}
              aria-pressed={effectivelyMuted}
              aria-label={
                effectivelyMuted
                  ? `Unmute ${displayTitle}, khôi phục ${state.lastNonZeroVolume}%`
                  : `Mute ${displayTitle}`
              }
              title={
                effectivelyMuted
                  ? `Unmute (${state.lastNonZeroVolume}%)`
                  : "Mute"
              }
              onClick={() => onToggleMute(tabId, !effectivelyMuted)}
            >
              {effectivelyMuted ? (
                <svg className="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 6h2.6l3.4-2.8v9.6L5.1 10H2.5V6Zm8.5.4 2.8 3.2m0-3.2L11 9.6"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg className="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 6h2.6l3.4-2.8v9.6L5.1 10H2.5V6Zm8.5.2a3 3 0 0 1 0 3.6m1.8-5.3a5.5 5.5 0 0 1 0 7"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </button>

            <input
              className="volume-slider"
              type="range"
              min={MIN_VOLUME}
              max={MAX_VOLUME}
              step={VOLUME_STEP}
              value={effectivePercent}
              disabled={isBusy}
              aria-label={`Âm lượng ${displayTitle}`}
              aria-valuemin={MIN_VOLUME}
              aria-valuemax={MAX_VOLUME}
              aria-valuenow={effectivePercent}
              aria-valuetext={`${effectivePercent}%`}
              style={{ "--slider-fill": `${fillRatio}%` } as React.CSSProperties}
              onChange={(event) => onVolumeChange(tabId, Number(event.target.value))}
            />

            <span
              className={`mixer-percent ${isBoosted ? "mixer-percent--boost" : ""}`}
              data-testid={`volume-readout-${tabId}`}
            >
              {effectivePercent}%
            </span>
          </div>

          {isManaged && (
            <div className="mixer-footer-row">
              <div className="mini-presets" role="group" aria-label={`Mức đặt trước cho ${displayTitle}`}>
                {VOLUME_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={isBusy}
                    className={`mini-preset-btn ${
                      effectivePercent === preset ? "mini-preset-btn--active" : ""
                    }`}
                    aria-pressed={effectivePercent === preset}
                    aria-label={`Đặt ${displayTitle} ${preset}%`}
                    onClick={() => onVolumeChange(tabId, preset)}
                  >
                    {preset}%
                  </button>
                ))}
              </div>

              <div className="mini-actions">
                <button
                  type="button"
                  className="mini-btn"
                  disabled={isBusy}
                  aria-label={`Reset ${displayTitle} về 100%`}
                  onClick={() => onReset(tabId)}
                >
                  Reset
                </button>
                <button
                  type="button"
                  className="mini-btn mini-btn--stop"
                  disabled={isBusy}
                  aria-label={`Dừng điều khiển ${displayTitle}`}
                  onClick={() => onStop(tabId)}
                >
                  Stop
                </button>
              </div>
            </div>
          )}

          {isBoosted && (
            <p className="boost-note" role="note">
              Mức &gt;100% có thể gây méo tiếng
            </p>
          )}
          {state.boostLimited && (
            <p className="subtle-notice" role="note">
              Tab nền bị giới hạn tối đa 100% do chính sách CORS của nguồn phát.
            </p>
          )}
          {isManaged && state.hasAudioTrack === false && (
            <p className="subtle-notice" role="status">
              Chưa phát hiện luồng âm thanh trên tab này.
            </p>
          )}
        </div>
      )}

      {state.status === "ERROR" && (
        <div className="item-error-box" role="alert">
          <p className="item-error-msg">
            {state.errorMessage ?? ERROR_CATALOG.UNKNOWN_ERROR.message}
          </p>
          <div className="item-error-actions">
            {(needsInvocation || isDomNotFound) && (
              <>
                <button
                  type="button"
                  className="mini-btn mini-btn--enable"
                  disabled={isBusy}
                  onClick={() => onToggleMute(tabId, true)}
                >
                  Mute tab
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => onFocusTab(tabId, windowId)}
                >
                  Mở tab để TabCapture
                </button>
              </>
            )}
            {isPlayBlocked && (
              <button
                type="button"
                className="mini-btn mini-btn--enable"
                onClick={() => onFocusTab(tabId, windowId)}
              >
                Mở tab để phát
              </button>
            )}
            {isSuspended && (
              <button
                type="button"
                className="mini-btn mini-btn--enable"
                disabled={isBusy}
                onClick={() => onResumeAudio(tabId)}
              >
                Kích hoạt lại audio
              </button>
            )}
            {!needsInvocation && !isDomNotFound && !isPlayBlocked && isRecoverable && (
              <button
                type="button"
                className="mini-btn mini-btn--enable"
                disabled={isBusy}
                onClick={() => onEnable(tabId)}
              >
                Thử lại
              </button>
            )}
            <button
              type="button"
              className="mini-btn"
              onClick={() => onClearError(tabId)}
            >
              Đóng lỗi
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
