import type { Store } from '@ovh/core';
import type { AudioWork, LiveAdapter, Scheduler, SessionId } from '@ovh/core/contracts';

/** Client delegation starts its model turn without any event. */
const delegationPollMs = 500;

/**
 * Tells the attached client whether work of the call's conversation runs right now.
 * A repeated `active: true` means that new work joined.
 */
export class WorkSignal {
  private reported = false;
  private known = new Set<string>();
  private queued = false;
  private cancelPoll: (() => void) | undefined;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      scheduler: Scheduler;
      attached: () => boolean;
      send: (data: string) => void;
    },
  ) {
    this.unsubscribe = options.store.subscribe((event) => {
      if (event.sessionId === options.sessionId) this.changed();
    });
  }

  /** A new client knows nothing yet. */
  attach(): void {
    this.reported = false;
    this.known.clear();
    this.refresh();
    this.stop();
    if (this.options.live.capabilities.toolMode === 'client') this.poll();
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
    this.cancelPoll = undefined;
  }

  close(): void {
    this.stop();
    this.unsubscribe();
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
    const ids = this.running();
    const joined = ids.some((id) => !this.known.has(id));
    this.known = new Set(ids);
    const active = ids.length > 0;
    if (active === this.reported && !(active && joined)) return;
    this.reported = active;
    const message: AudioWork = { type: 'work', active };
    this.options.send(JSON.stringify(message));
  }

  private running(): string[] {
    const { store, sessionId, live } = this.options;
    const { ids, waitingForInput } = store.runningWork(sessionId);
    return live.delegatedWork && !waitingForInput ? [...ids, 'delegation'] : ids;
  }
}
