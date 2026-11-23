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
  return <button type="button">{label}</button>;
}
