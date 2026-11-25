import { vi } from "vitest";
import type { SessionStorageArea } from "../../background/session-store.ts";

export class MockMediaStreamTrack {
  readonly id: string;
  readonly kind = "audio";
  readyState: MediaStreamTrackState = "live";
  stopCalls = 0;
  private listeners = new Map<string, Set<() => void>>();

  constructor(id = "track-1") {
    this.id = id;
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  stop(): void {
    this.stopCalls += 1;
    this.readyState = "ended";
  }

  emitEnded(): void {
    this.readyState = "ended";
    for (const listener of Array.from(this.listeners.get("ended") ?? [])) {
      listener();
    }
  }
}

export class MockMediaStream {
  readonly id: string;
  private readonly tracks: MockMediaStreamTrack[];

  constructor(tracks: MockMediaStreamTrack[] = [new MockMediaStreamTrack()], id = "stream-1") {
    this.tracks = tracks;
    this.id = id;
  }

  getAudioTracks(): MediaStreamTrack[] {
    return this.tracks as unknown as MediaStreamTrack[];
  }

  getTracks(): MediaStreamTrack[] {
    return this.tracks as unknown as MediaStreamTrack[];
  }
}

export class MockAudioParam {
  value = 1;
  readonly setValueAtTime = vi.fn((val: number) => {
    this.value = val;
  });
  readonly setTargetAtTime = vi.fn((target: number) => {
    this.value = target;
  });
}

export class MockGainNode {
  readonly gain = new MockAudioParam();
  readonly connectedTo: unknown[] = [];
  disconnectCalls = 0;

  connect(dest: unknown): unknown {
    this.connectedTo.push(dest);
    return dest;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.connectedTo.length = 0;
  }
}

export class MockMediaStreamAudioSourceNode {
  readonly stream: MediaStream;
  readonly connectedTo: unknown[] = [];
  disconnectCalls = 0;

  constructor(stream: MediaStream) {
    this.stream = stream;
  }

  connect(dest: unknown): unknown {
    this.connectedTo.push(dest);
    return dest;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.connectedTo.length = 0;
  }
}

export class MockAudioContext {
  state: AudioContextState = "running";
  currentTime = 1.25;
  readonly destination = { maxChannelCount: 2 } as unknown as AudioDestinationNode;
  readonly createdSources: MockMediaStreamAudioSourceNode[] = [];
  readonly createdGains: MockGainNode[] = [];
  resumeCalls = 0;
  closeCalls = 0;
  failOnCreateSource = false;

  createMediaStreamSource(stream: MediaStream): MediaStreamAudioSourceNode {
    if (this.failOnCreateSource) {
      throw new Error("Simulated createMediaStreamSource failure");
    }
    const source = new MockMediaStreamAudioSourceNode(stream);
    this.createdSources.push(source);
    return source as unknown as MediaStreamAudioSourceNode;
  }

  createGain(): GainNode {
    const gain = new MockGainNode();
    this.createdGains.push(gain);
    return gain as unknown as GainNode;
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.state === "suspended") {
      this.state = "running";
    }
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.state = "closed";
  }
}

export class InMemorySessionStorage implements SessionStorageArea {
  private store: Record<string, unknown> = {};

  async get(
    keys?: string | string[] | Record<string, unknown> | null,
  ): Promise<Record<string, unknown>> {
    if (!keys) {
      return structuredClone(this.store);
    }
    const keyList = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
    const out: Record<string, unknown> = {};
    for (const k of keyList) {
      if (k in this.store) {
        out[k] = structuredClone(this.store[k]);
      }
    }
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) {
      this.store[k] = structuredClone(v);
    }
  }
}
