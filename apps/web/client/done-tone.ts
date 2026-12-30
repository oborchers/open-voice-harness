import type { Scheduler } from '@ovh/core/contracts';

/** Confirmations this close together are one sound. */
export const doneMergeMs = 2_000;
/** A sound that found no pause within this time is dropped. */
export const doneWaitMs = 5_000;

/** Plays the sound for something passed on at once, or at the next pause in speech. */
export class DoneTone {
  private userSpeaking = false;
  private modelSpeaking = false;
  private playedAt: number | undefined;
  private expire: (() => void) | undefined;

  constructor(
    private readonly options: {
      scheduler: Scheduler;
      now: () => number;
      play: () => void;
    },
  ) {}

  /** The server confirmed that something was passed on. */
  confirm(): void {
    const now = this.options.now();
    if (this.playedAt !== undefined && now - this.playedAt < doneMergeMs) return;
    this.drop();
    this.expire = this.options.scheduler.after(doneWaitMs, () => this.drop());
    this.flush();
  }

  user(speaking: boolean): void {
    this.userSpeaking = speaking;
    this.flush();
  }

  model(speaking: boolean): void {
    this.modelSpeaking = speaking;
    this.flush();
  }

  /** A new, finished or lost call keeps nothing of the last one. */
  reset(): void {
    this.drop();
    this.userSpeaking = this.modelSpeaking = false;
    this.playedAt = undefined;
  }

  private drop(): void {
    this.expire?.();
    this.expire = undefined;
  }

  private flush(): void {
    if (!this.expire || this.userSpeaking || this.modelSpeaking) return;
    this.drop();
    this.playedAt = this.options.now();
    this.options.play();
  }
}
