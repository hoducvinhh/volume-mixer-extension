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

  private constructor(params: {
    tabId: number;
    context: AudioContext;
    stream: MediaStream;
    source: MediaStreamAudioSourceNode;
    gainNode: GainNode;
    volume: number;
    isMuted: boolean;
    lastNonZeroVolume: number;
    hasAudioTrack: boolean;
  }) {
    this.tabId = params.tabId;
    this.context = params.context;
    this.stream = params.stream;
    this.source = params.source;
    this.gainNode = params.gainNode;
    this.volume = params.volume;
    this.isMuted = params.isMuted;
    this.lastNonZeroVolume = params.lastNonZeroVolume;
    this.hasAudioTrack = params.hasAudioTrack;
  }

  static create(params: {
    context: AudioContext;
    tabId: number;
    stream: MediaStream;
    initialVolume?: number;
    onEnded?: (tabId: number) => void;
  }): TabAudioPipeline {
    const { context, tabId, stream, initialVolume = DEFAULT_VOLUME, onEnded } = params;
    const transition = applyVolumeTransition(
      { volume: DEFAULT_VOLUME, isMuted: false, lastNonZeroVolume: DEFAULT_VOLUME },
      initialVolume,
    );

    const audioTracks = stream.getAudioTracks();
    const hasAudioTrack = audioTracks.length > 0;

    let source: MediaStreamAudioSourceNode | null = null;
    let gainNode: GainNode | null = null;

    try {
      const createdSource = context.createMediaStreamSource(stream);
      source = createdSource;
      const createdGain = context.createGain();
      gainNode = createdGain;
      const targetGain = volumePercentToGain(transition.volume);
      createdGain.gain.setValueAtTime(targetGain, context.currentTime);

      createdSource.connect(createdGain);
      createdGain.connect(context.destination);
    } catch {
      stopStreamTracks(stream);
      throw new Error('setup failed');
    }
    return undefined as unknown as TabAudioPipeline;
  }
}
