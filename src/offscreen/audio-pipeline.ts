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

      const pipeline = new TabAudioPipeline({
        tabId,
        context,
        stream,
        source: createdSource,
        gainNode: createdGain,
        volume: transition.volume,
        isMuted: transition.isMuted,
        lastNonZeroVolume: transition.lastNonZeroVolume,
        hasAudioTrack,
      });

      if (onEnded) {
        for (const track of audioTracks) {
          const handler = () => {
            if (!pipeline.disposed) {
              onEnded(tabId);
            }
          };
          track.addEventListener("ended", handler, { once: true });
          pipeline.trackListeners.push({ track, handler });
        }
      }

      return pipeline;
    } catch (error) {
      try {
        source?.disconnect();
      } catch {
        // Ignore disconnect error on partial setup.
      }
      try {
        gainNode?.disconnect();
      } catch {
        // Ignore disconnect error on partial setup.
      }
      stopStreamTracks(stream);
      throw error;
    }
  }

  private applyGainSmoothly(volumePercent: number): void {
    const targetGain = volumePercentToGain(volumePercent);
    this.gainNode.gain.setTargetAtTime(
      targetGain,
      this.context.currentTime,
      GAIN_SMOOTH_TIME_CONSTANT_SEC,
    );
  }

  setVolume(nextVolume: number): PipelineStatusInfo {
    const next = applyVolumeTransition(
      {
        volume: this.volume,
        isMuted: this.isMuted,
        lastNonZeroVolume: this.lastNonZeroVolume,
      },
      nextVolume,
    );
    this.volume = next.volume;
    this.isMuted = next.isMuted;
    this.lastNonZeroVolume = next.lastNonZeroVolume;
    this.applyGainSmoothly(this.volume);
    return this.getStatus();
  }

  setMuted(muted: boolean): PipelineStatusInfo {
    const next = applyMuteTransition(
      {
        volume: this.volume,
        isMuted: this.isMuted,
        lastNonZeroVolume: this.lastNonZeroVolume,
      },
      muted,
    );
    this.volume = next.volume;
    this.isMuted = next.isMuted;
    this.lastNonZeroVolume = next.lastNonZeroVolume;
    this.applyGainSmoothly(this.volume);
    return this.getStatus();
  }

  reset(): PipelineStatusInfo {
    const next = applyResetTransition();
    this.volume = next.volume;
    this.isMuted = next.isMuted;
    this.lastNonZeroVolume = next.lastNonZeroVolume;
    this.applyGainSmoothly(this.volume);
    return this.getStatus();
  }

  isStreamAlive(): boolean {
    if (this.disposed) {
      return false;
    }
    const tracks = this.stream.getTracks();
    return tracks.length === 0 || tracks.some((track) => track.readyState === "live");
  }

  getStatus(): PipelineStatusInfo {
    return {
      tabId: this.tabId,
      volume: this.volume,
      isMuted: this.isMuted,
      lastNonZeroVolume: this.lastNonZeroVolume,
      status: resolveEffectiveStatus(this.volume, this.isMuted),
      hasAudioTrack: this.hasAudioTrack,
      audioContextState: this.context.state,
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    for (const { track, handler } of this.trackListeners) {
      try {
        track.removeEventListener("ended", handler);
      } catch {
        // Ignore cleanup listener errors.
      }
    }
    this.trackListeners.length = 0;

    stopStreamTracks(this.stream);

    try {
      this.source.disconnect();
    } catch {
      // Ignore already disconnected node.
    }
    try {
      this.gainNode.disconnect();
    } catch {
      // Ignore already disconnected node.
    }
  }
}
