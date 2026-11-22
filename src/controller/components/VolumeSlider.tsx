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

  return (
    <section className="volume-section" aria-label="Điều chỉnh âm lượng tab">
      <div className="volume-readout-row">
        <span className="volume-value" data-testid="volume-readout">
          {effectivePercent}%
        </span>
        {isBoosted && (
          <span className="boost-note" role="note">
            Mức &gt;100% có thể gây méo tiếng
          </span>
        )}
      </div>

      <div className="slider-wrap">
        <input
          id="tabsound-volume-slider"
          className="volume-slider"
          type="range"
          min={MIN_VOLUME}
          max={MAX_VOLUME}
          step={VOLUME_STEP}
          value={effectivePercent}
          disabled={disabled}
          aria-label="Âm lượng tab"
          aria-valuemin={MIN_VOLUME}
          aria-valuemax={MAX_VOLUME}
          aria-valuenow={effectivePercent}
          aria-valuetext={`${effectivePercent}%`}
          style={{ "--slider-fill": `${fillRatio}%` } as React.CSSProperties}
          onChange={(event) => {
            onChange(Number(event.target.value));
          }}
        />
        <div className="slider-ticks" aria-hidden="true">
          <span>0%</span>
          <span className="tick-100">100%</span>
          <span>200%</span>
        </div>
      </div>
    </section>
  );
}
