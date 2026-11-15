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

export class TabAudioPipeline {
  readonly tabId: number;
  private readonly context: AudioContext;
  private readonly stream: MediaStream;
  private readonly source: MediaStreamAudioSourceNode;
  private readonly gainNode: GainNode;
  private readonly hasAudioTrack: boolean;
  private readonly trackListeners: Array<{ track: MediaStreamTrack; handler: () => void }> = [];

  private volume: number;
  private isMuted: boolean;
  private lastNonZeroVolume: number;
  private disposed = false;
}
