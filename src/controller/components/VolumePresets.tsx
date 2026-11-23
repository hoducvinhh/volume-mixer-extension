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
  return (
    <section className="presets-section" aria-label="Mức âm lượng đặt trước">
      <div className="presets-grid">
        {VOLUME_PRESETS.map((preset) => {
          const isActive = currentVolume === preset;
          return (
            <button
              key={preset}
              type="button"
              disabled={disabled}
              className={`preset-btn ${isActive ? "preset-btn--active" : ""}`}
              aria-pressed={isActive}
              aria-label={`Đặt âm lượng ${preset}%`}
              onClick={() => onSelectPreset(preset)}
            >
              {preset}%
            </button>
          );
        })}
      </div>
    </section>
  );
}
