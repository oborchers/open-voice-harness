import type { Store } from '@ovh/core';
import type { AudioWork, LiveAdapter, LiveEvent, Scheduler, SessionId } from '@ovh/core/contracts';

/** Client delegation starts its model turn without any event. */
const delegationPollMs = 500;
/** A delegation that reports no step for this long hangs, so silence hands the turn back. */
export const delegationHangMs = 180_000;

/** The working sound setting, which also applies to a running call. */
export interface WorkingSoundSetting {
  enabled(): boolean;
  subscribe(listener: () => void): () => void;
}

/**
 * Tells the attached client whether the caller is waiting for the model: a delegation thinks or
 * one of its tool calls runs. Work that continues in the background after the answer (agent
 * tasks, remote MCP tasks, detached calls) and waits for the caller do not count.
 */
export class WorkSignal {
  private reported = false;
  private queued = false;
  private progressAt: number | undefined;
  private cancelHang: (() => void) | undefined;
  private cancelPoll: (() => void) | undefined;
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
    this.reported = false;
    this.stop();
    this.refresh();
    if (this.options.live.capabilities.toolMode === 'client') this.poll();
  }

  /** A step of the delegation shows that it has not stopped. */
  observe(event: LiveEvent): void {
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

  stop(): void {
    this.cancelPoll?.();
    this.cancelHang?.();
    this.cancelPoll = this.cancelHang = undefined;
    this.progressAt = undefined;
  }

  close(): void {
    this.stop();
    for (const unsubscribe of this.unsubscribe) unsubscribe();
  }

  private now(): number {
    return this.options.store.voice.now();
  }

  private poll(): void {
    this.cancelPoll = this.options.scheduler.after(delegationPollMs, () => {
      if (!this.options.attached()) return;
      this.refresh();
      this.poll();
    });
  }

  private refresh(): void {
    if (!this.options.attached()) return;
    const { store, sessionId, setting } = this.options;
    const calls = store.toolCallQueries.hasRunningVoiceCalls(sessionId);
    const thinking = this.thinking(calls);
    const active = (setting?.enabled() ?? true) && (calls || thinking);
    if (active === this.reported) return;
    this.reported = active;
    const message: AudioWork = { type: 'work', active };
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
    if (remaining <= 0) return false;
    this.cancelHang = this.options.scheduler.after(remaining, () => this.refresh());
    return true;
  }
}
