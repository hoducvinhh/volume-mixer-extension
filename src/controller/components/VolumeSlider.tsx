import { MAX_VOLUME, MIN_VOLUME, VOLUME_STEP } from "../../shared/constants.ts";

interface VolumeSliderProps {
  volume: number;
  isMuted: boolean;
  disabled?: boolean;
  onChange: (volume: number) => void;
}

export function VolumeSlider({ volume, isMuted, disabled = false, onChange }: VolumeSliderProps) {
  const effectivePercent = isMuted ? 0 : volume;
  const fillRatio = ((effectivePercent - MIN_VOLUME) / (MAX_VOLUME - MIN_VOLUME)) * 100;
  const isBoosted = !isMuted && volume > 100;
  return <section className="volume-section" />;
}
