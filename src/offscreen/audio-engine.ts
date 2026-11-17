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

  constructor(deps?: Partial<AudioEngineDependencies>) {
    const defaults = defaultDependencies();
    this.deps = {
      createAudioContext: deps?.createAudioContext ?? defaults.createAudioContext,
      getUserMedia: deps?.getUserMedia ?? defaults.getUserMedia,
      onPipelineEnded: deps?.onPipelineEnded,
    };
  }

  getPipelineCount(): number {
    return this.pipelines.size;
  }

  hasPipeline(tabId: number): boolean {
    return this.pipelines.has(tabId);
  }

  private async ensureRunningContext(): Promise<AudioContext> {
    if (!this.context || this.context.state === "closed") {
      this.context = this.deps.createAudioContext();
    }
    if (this.context.state === "suspended") {
      try {
        await this.context.resume();
      } catch {
        // State check below handles failed resume cleanly.
      }
    }
    return this.context;
  }

  private async closeContextIfIdle(): Promise<void> {
    if (this.pipelines.size > 0 || !this.context) {
      return;
    }
    const ctx = this.context;
    this.context = null;
    if (ctx.state !== "closed") {
      try {
        await ctx.close();
      } catch {
        // Ignore close errors during idle teardown.
      }
    }
  }

  private handleTrackEnded = (tabId: number): void => {
    const pipeline = this.pipelines.get(tabId);
    if (!pipeline) {
      return;
    }
    this.pipelines.delete(tabId);
    pipeline.dispose();
    void this.closeContextIfIdle();
    this.deps.onPipelineEnded?.(tabId);
  };

  async startCapture(
    tabId: number,
    streamId: string,
    initialVolume: number = DEFAULT_VOLUME,
  ): Promise<PipelineStatusInfo> {
    const existing = this.pipelines.get(tabId);
    if (existing) {
      if (existing.isStreamAlive()) {
        return existing.getStatus();
      }
      this.pipelines.delete(tabId);
      existing.dispose();
    }

    let stream: MediaStream;
    try {
      const constraints: MediaStreamConstraints = {
        audio: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
          },
        } as unknown as MediaTrackConstraints,
        video: false,
      };
      stream = await this.deps.getUserMedia(constraints);
    } catch (error) {
      const info = toErrorInfo(error, "GET_USER_MEDIA_FAILED");
      throw new TabSoundError(info.code, info.message);
    }

    let context: AudioContext;
    try {
      context = await this.ensureRunningContext();
      if (context.state === "suspended") {
        throw new TabSoundError("AUDIO_CONTEXT_SUSPENDED");
      }

      const pipeline = TabAudioPipeline.create({
        context,
        tabId,
        stream,
        initialVolume,
        onEnded: this.handleTrackEnded,
      });

      this.pipelines.set(tabId, pipeline);
      return pipeline.getStatus();
    } catch (error) {
      stopStreamTracks(stream);
      await this.closeContextIfIdle();
      if (error instanceof TabSoundError) {
        throw error;
      }
      const info = toErrorInfo(error, "GET_USER_MEDIA_FAILED");
      throw new TabSoundError(info.code, info.message);
    }
  }

  private requirePipeline(tabId: number): TabAudioPipeline {
    const pipeline = this.pipelines.get(tabId);
    if (!pipeline) {
      throw new TabSoundError("PIPELINE_NOT_FOUND");
    }
    return pipeline;
  }

  setVolume(tabId: number, volume: number): PipelineStatusInfo {
    const pipeline = this.requirePipeline(tabId);
    return pipeline.setVolume(volume);
  }

  setMute(tabId: number, muted: boolean): PipelineStatusInfo {
    const pipeline = this.requirePipeline(tabId);
    return pipeline.setMuted(muted);
  }

  resetVolume(tabId: number): PipelineStatusInfo {
    const pipeline = this.requirePipeline(tabId);
    return pipeline.reset();
  }

  async resumeAudioContext(tabId: number): Promise<PipelineStatusInfo> {
    const pipeline = this.requirePipeline(tabId);
    const context = await this.ensureRunningContext();
    if (context.state === "suspended") {
      throw new TabSoundError("AUDIO_CONTEXT_SUSPENDED");
    }
    return pipeline.getStatus();
  }

  async stopCapture(tabId: number): Promise<{ stopped: boolean }> {
    const pipeline = this.pipelines.get(tabId);
    if (!pipeline) {
      return { stopped: false };
    }
    this.pipelines.delete(tabId);
    pipeline.dispose();
    await this.closeContextIfIdle();
    return { stopped: true };
  }

  getStatus(tabId?: number): PipelineStatusInfo | PipelineStatusInfo[] | null {
    if (tabId !== undefined) {
      return this.pipelines.get(tabId)?.getStatus() ?? null;
    }
    return Array.from(this.pipelines.values(), (pipeline) => pipeline.getStatus());
  }

  async disposeAll(): Promise<void> {
    for (const pipeline of this.pipelines.values()) {
      pipeline.dispose();
    }
    this.pipelines.clear();
    await this.closeContextIfIdle();
  }
}
