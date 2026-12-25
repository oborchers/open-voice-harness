import type { Scheduler } from '@ovh/core/contracts';

export interface CutPorts {
  scheduler: Scheduler;
  now(this: void): number;
  mute(muted: boolean): void;
  /** How much sound waits in the receive buffer right now, in milliseconds. */
  buffered(): Promise<number | undefined>;
}

/**
 * Silences an interrupted answer until its rest has left the receive buffer. The next answer queues
 * behind that rest, so its beginning stays audible. Without a measurement the sound returns at once.
 */
export class RtcCut {
  private mutedAt = 0;
  private rest: Promise<number | undefined> | undefined;
  private cancel: (() => void) | undefined;

  constructor(private readonly ports: CutPorts) {}

  interrupted(): void {
    this.close();
    this.ports.mute(true);
    this.mutedAt = this.ports.now();
    this.rest = this.ports.buffered().catch(() => undefined);
  }
  /** The next answer is announced. */
  resumed(): void {
    const rest = this.rest;
    if (!rest) return this.ports.mute(false);
    void rest.then((buffered = 0) => {
      // A later interruption or the end of the peer replaced this one.
      if (this.rest !== rest) return;
      this.cancel?.();
      const wait = this.mutedAt + buffered - this.ports.now();
      if (wait <= 0) this.end();
      else this.cancel = this.ports.scheduler.after(wait, () => this.end());
    });
  }
  close(): void {
    this.rest = undefined;
    this.cancel?.();
    this.cancel = undefined;
  }
  private end(): void {
    this.close();
    this.ports.mute(false);
  }
}
