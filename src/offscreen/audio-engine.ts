import { DEFAULT_VOLUME } from "../shared/constants.ts";
import { TabSoundError, toErrorInfo } from "../shared/errors.ts";
import type { PipelineStatusInfo } from "../shared/types.ts";
import { stopStreamTracks, TabAudioPipeline } from "./audio-pipeline.ts";

export interface AudioEngineDependencies {
  createAudioContext: () => AudioContext;
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  onPipelineEnded?: (tabId: number) => void;
}

function defaultDependencies(): AudioEngineDependencies {
  return {
    createAudioContext: () => new AudioContext(),
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  };
}

export class AudioEngine {
  private readonly deps: AudioEngineDependencies;
  private readonly pipelines = new Map<number, TabAudioPipeline>();
  private context: AudioContext | null = null;
}
