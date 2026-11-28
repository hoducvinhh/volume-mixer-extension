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

  async getSnapshot(): Promise<SessionSnapshot> {
    const data = await this.storage.get([STORAGE_KEYS.TAB_AUDIO_STATES]);
    const rawStates = data[STORAGE_KEYS.TAB_AUDIO_STATES];
    const tabAudioStates =
      typeof rawStates === "object" && rawStates !== null && !Array.isArray(rawStates)
        ? (rawStates as Record<string, TabAudioState>)
        : {};

    return { tabAudioStates };
  }

  async getAllTabStates(): Promise<Record<string, TabAudioState>> {
    const snapshot = await this.getSnapshot();
    return snapshot.tabAudioStates;
  }

  async getTabState(tabId: number): Promise<TabAudioState | undefined> {
    const states = await this.getAllTabStates();
    return states[String(tabId)];
  }

  async upsertTabState(state: TabAudioState): Promise<void> {
    return this.enqueue(async () => {
      const states = await this.getAllTabStates();
      const nextStates: Record<string, TabAudioState> = {
        ...states,
        [String(state.tabId)]: state,
      };
      await this.storage.set({ [STORAGE_KEYS.TAB_AUDIO_STATES]: nextStates });
    });
  }

  async deleteTabState(tabId: number): Promise<void> {
    return this.enqueue(async () => {
      const states = await this.getAllTabStates();
      const key = String(tabId);
      if (!(key in states)) {
        return;
      }
      const nextStates = { ...states };
      delete nextStates[key];
      await this.storage.set({ [STORAGE_KEYS.TAB_AUDIO_STATES]: nextStates });
    });
  }

  async replaceAllTabStates(nextStates: Record<string, TabAudioState>): Promise<void> {
    return this.enqueue(async () => {
      await this.storage.set({ [STORAGE_KEYS.TAB_AUDIO_STATES]: nextStates });
    });
  }
}
