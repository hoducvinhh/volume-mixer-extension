import { DEFAULT_VOLUME, GAIN_SMOOTH_TIME_CONSTANT_SEC } from "../shared/constants.ts";
import type { PipelineStatusInfo } from "../shared/types.ts";
import {
  applyMuteTransition,
  applyResetTransition,
  applyVolumeTransition,
  resolveEffectiveStatus,
  volumePercentToGain,
} from "../shared/volume.ts";

export function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    if (track.readyState === "ended") {
      continue;
    }
    try {
      track.stop();
    } catch {
      // Ignore already stopped tracks during cleanup.
    }
  }
}
