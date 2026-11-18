import { STORAGE_KEYS } from "../shared/constants.ts";
import type { SessionSnapshot, TabAudioState } from "../shared/types.ts";

export interface SessionStorageArea {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export class SessionStore {
  private readonly storage: SessionStorageArea;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(storage?: SessionStorageArea) {
    this.storage = storage ?? chrome.storage.session;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(task, task);
    this.mutationQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
