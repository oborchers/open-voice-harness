import { profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
} from '@ovh/core/contracts';

/** Local speech detection alone must never redirect the provider. */
export class VoiceInterruption {
  private pending = false;
  private cancel: (() => void) | undefined;
  private cancelLimit: (() => void) | undefined;
  private speaking = false;
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      live: LiveAdapter;
      profile: RuntimeConfig['profile'];
      scheduler: Scheduler;
      confirmed(): void;
      abandoned(): void;
    },
  ) {}
  stop(reason: 'speech' | 'manual' | 'device' | undefined, playing: boolean): void {
    this.reset();
    if (!playing) return;
    this.pending = reason === 'speech';
    if (reason === 'manual') this.request(reason);
    if (this.pending) {
      this.cancelLimit = this.options.scheduler.after(15000, () => this.reset());
      this.activity(this.speaking);
    }
  }
  activity(speaking?: boolean): void {
    if (speaking === undefined) return;
    this.speaking = speaking;
    if (!this.pending) return;
    this.cancel?.();
    this.cancel = speaking ? undefined : this.options.scheduler.after(8000, () => this.reset());
  }
  event(event: LiveEvent): void {
    // Transcript deltas can be the old answer's trailing fragments after a clear.
    // Only the client's explicit false-stop release can disprove a pending stop.
    if (event.type !== 'transcript' || event.role !== 'user' || !event.text.trim()) return;
    if (!this.pending) return;
    this.options.confirmed();
    this.reset();
    this.request('speech');
  }
  reset(): void {
    this.pending = false;
    this.cancel?.();
    this.cancel = undefined;
    this.cancelLimit?.();
    this.cancelLimit = undefined;
    this.options.abandoned();
  }
  private request(reason: 'speech' | 'manual'): void {
    const { live, profile, store, id } = this.options;
    const instruction = profile.strings['interruption_instructions'];
    if (instruction && live.steer?.(profileText(instruction)))
      store.recordEvent(id, 'live.interruption_requested', { reason });
  }
}
