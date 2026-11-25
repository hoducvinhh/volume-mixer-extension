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
