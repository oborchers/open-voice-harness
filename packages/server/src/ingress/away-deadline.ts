import type { Scheduler } from '@ovh/core/contracts';

/** The one deadline that ends a call whose browser went away. */
export class AwayDeadline {
  private cancel: (() => void) | undefined;
  private leaving = false;

  constructor(
    private readonly scheduler: Scheduler,
    private readonly recovery: { graceSeconds?: number; leaveSeconds?: number } | undefined,
  ) {}

  /** The page said it is unloading. False when the leave window is off. */
  leave(): boolean {
    this.leaving = this.leaveSeconds() > 0;
    return this.leaving;
  }

  get running(): boolean {
    return this.cancel !== undefined;
  }

  /** Starts the deadline for a browser that just went away. Returns whether one runs. */
  start(expire: (reload: boolean) => void): boolean {
    const reload = this.leaving;
    const wait = reload ? this.leaveSeconds() : (this.recovery?.graceSeconds ?? 0);
    this.cancel?.();
    this.cancel = undefined;
    if (wait > 0)
      this.cancel = this.scheduler.after(wait * 1000, () => {
        this.cancel = undefined;
        expire(reload);
      });
    return wait > 0;
  }

  reloadRemainingMs = (elapsedMs: number): number | undefined => {
    if (this.leaving) return Math.max(0, Math.ceil(this.leaveSeconds() * 1000 - elapsedMs));
  };

  private leaveSeconds(): number {
    return this.recovery?.leaveSeconds ?? 20;
  }

  /** A browser returned or the call ended. */
  clear(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.leaving = false;
  }
}
