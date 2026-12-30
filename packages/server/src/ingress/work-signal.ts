import type { Store } from '@ovh/core';
import type {
  AudioDone,
  AudioWork,
  LiveAdapter,
  LiveEvent,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';
import { awaitsAnswer } from './awaited-work';

/** A delegation that reports no step for this long hangs, so silence hands the turn back. */
export const delegationHangMs = 180_000;

/** Without delegated work a model reports no end of a request, so this quiet stands for it. */
export const doneQuietMs = 2_000;

/** The working sound setting, which also applies to a running call. */
export interface WorkingSoundSetting {
  enabled(): boolean;
  subscribe(listener: () => void): () => void;
}

/**
 * Tells the attached client what the caller is waiting for. `active`: the model works, so a
 * delegation thinks or one of its tool calls runs. `waiting`: work of this call continues in the
 * background and its answer is outstanding. Waits for the caller do not count.
 *
 * The same view of the model's work ends a request: the done sound for the writes of a request
 * is held until no call of it is open and no delegation thinks. The model learns it then too.
 */
export class WorkSignal {
  private reported = { active: false, waiting: false };
  private queued = false;
  private progressAt: number | undefined;
  private cancelHang: (() => void) | undefined;
  /** What the writing calls of the running request came to. One failure silences all. */
  private done: 'confirmed' | 'spoiled' | undefined;
  /** The provider connection that asked for one of those calls still runs. */
  private tellModel = false;
  private cancelQuiet: (() => void) | undefined;
  private readonly unsubscribe: (() => void)[];

  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      setting?: WorkingSoundSetting | undefined;
      attached: () => boolean;
      send: (data: string) => void;
    },
  ) {
    this.unsubscribe = [
      options.store.subscribe((event) => {
        if (event.sessionId === options.sessionId) this.changed();
      }),
      options.setting?.subscribe(() => this.changed()) ?? (() => {}),
    ];
  }

  /** A new client knows nothing yet. */
  attach(): void {
    this.reported = { active: false, waiting: false };
    this.stop();
    this.refresh();
  }

  /** A writing call of this voice call was confirmed, or it failed or still waits. */
  outcome(confirmed: boolean, sameConnection = true): void {
    if (!confirmed) this.done = 'spoiled';
    else this.done ??= 'confirmed';
    this.tellModel ||= sameConnection;
    this.quietOver();
    this.changed();
  }

  /** A step of the delegation shows that it has not stopped. */
  observe(event: LiveEvent): void {
    if (event.type === 'closed') this.forget();
    if (event.type === 'providerEvent' && event.delegationId) this.progressAt = this.now();
    this.changed();
  }

  /** Coalesces a burst of changes and reads after the writer has finished. */
  changed(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.refresh();
    });
  }

  /** A hang-up, a new client or a lost provider leaves nothing to sound for. */
  stop(): void {
    this.forget();
    this.cancelHang?.();
    this.cancelHang = undefined;
    this.progressAt = undefined;
  }

  close(): void {
    this.stop();
    for (const unsubscribe of this.unsubscribe) unsubscribe();
  }

  private forget(): void {
    this.quietOver();
    this.done = undefined;
    this.tellModel = false;
  }

  private quietOver(): void {
    this.cancelQuiet?.();
    this.cancelQuiet = undefined;
  }

  private now(): number {
    return this.options.store.voice.now();
  }

  private refresh(): void {
    if (!this.options.attached()) return;
    const { store, sessionId, setting } = this.options;
    const calls = store.toolCallQueries.hasRunningVoiceCalls(sessionId);
    const thinking = this.thinking(calls);
    this.conclude(calls || thinking);
    const enabled = setting?.enabled() ?? true;
    const active = enabled && (calls || thinking);
    const waiting = enabled && awaitsAnswer(store, sessionId);
    if (active === this.reported.active && waiting === this.reported.waiting) return;
    this.reported = { active, waiting };
    const message: AudioWork = { type: 'work', active, waiting };
    this.options.send(JSON.stringify(message));
  }

  /** The delegated model works between its tool calls, as long as it still shows steps. */
  private thinking(calls: boolean): boolean {
    this.cancelHang?.();
    this.cancelHang = undefined;
    if (calls || !this.options.live.delegatedWork) {
      this.progressAt = undefined;
      return false;
    }
    this.progressAt ??= this.now();
    const remaining = this.progressAt + delegationHangMs - this.now();
    if (remaining <= 0) {
      this.forget();
      return false;
    }
    this.cancelHang = this.options.scheduler.after(remaining, () => this.refresh());
    return true;
  }

  /** Reports the finished request once. Background work does not hold it. */
  private conclude(working: boolean): void {
    if (!this.done) return;
    const { store, sessionId, live, scheduler } = this.options;
    // This can run before a finished call has handed its result to the model. A call of a batch
    // can also still wait for its turn while none runs.
    const unfinished = working || live.immediateWork === true;
    if (unfinished || store.toolCallQueries.hasQueuedVoiceCalls(sessionId)) return this.quietOver();
    if (live.delegatedWork !== undefined) return this.release();
    this.cancelQuiet ??= scheduler.after(doneQuietMs, () => this.release());
  }

  private release(): void {
    const confirmed = this.done === 'confirmed';
    const { tellModel } = this;
    this.forget();
    if (!confirmed || !this.options.attached()) return;
    const message: AudioDone = { type: 'done' };
    this.options.send(JSON.stringify(message));
    if (tellModel) this.options.live.confirmHandoff?.();
  }
}
