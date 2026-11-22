import { VOLUME_PRESETS } from "../../shared/constants.ts";

interface VolumePresetsProps {
  currentVolume: number;
  disabled?: boolean;
  onSelectPreset: (volume: number) => void;
}

export function VolumePresets({
  currentVolume,
  disabled = false,
  onSelectPreset,
}: VolumePresetsProps) {
): JSX.Element {
  return <section className="presets-section" />;
}
