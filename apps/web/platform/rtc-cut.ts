import type { Scheduler } from '@ovh/core/contracts';

export interface CutPorts {
  scheduler: Scheduler;
  now(this: void): number;
  mute(muted: boolean): void;
  /** An estimate in milliseconds of how long the sound still in the receive buffer takes. */
  delayEstimate(): Promise<number | undefined>;
}

/**
 * Silences an interrupted answer for as long as its rest is estimated to stay in the receive buffer.
 * The next answer queues behind that rest. A short estimate lets an end of the old answer through, a
 * long one may cut the first moment of the next. Without one the sound returns at once.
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
    this.rest = this.ports.delayEstimate().catch(() => undefined);
  }
  /** The next answer is announced. */
  resumed(): void {
    const rest = this.rest;
    if (!rest) return this.ports.mute(false);
    void rest.then((estimate = 0) => {
      // A later interruption or the end of the peer replaced this one.
      if (this.rest !== rest) return;
      this.cancel?.();
      const wait = this.mutedAt + estimate - this.ports.now();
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
