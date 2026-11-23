interface MuteButtonProps {
  isMuted: boolean;
  volume: number;
  lastNonZeroVolume: number;
  disabled?: boolean;
  onToggleMute: (nextMuted: boolean) => void;
}

export function MuteButton({
  isMuted,
  volume,
  lastNonZeroVolume,
  disabled = false,
  onToggleMute,
}: MuteButtonProps) {
  const effectivelyMuted = isMuted || volume === 0;
  const label = effectivelyMuted
    ? `Unmute tab, khôi phục ${lastNonZeroVolume}%`
    : "Mute tab";

  return (
    <button
      type="button"
      disabled={disabled}
      className={`action-btn mute-btn ${effectivelyMuted ? "mute-btn--muted" : ""}`}
      aria-pressed={effectivelyMuted}
      aria-label={label}
      onClick={() => onToggleMute(!effectivelyMuted)}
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
      <span>{effectivelyMuted ? `Unmute (${lastNonZeroVolume}%)` : "Mute"}</span>
    </button>
  );
}
