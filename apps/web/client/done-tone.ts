import type { Scheduler } from '@ovh/core/contracts';

/** A sound that found no pause within this time is dropped. */
const doneWaitMs = 5_000;

/** Plays the sound for something passed on at once, or at the next pause in speech. */
export class DoneTone {
  private userSpeaking = false;
  private modelSpeaking = false;
  private expire: (() => void) | undefined;

  constructor(
    private readonly options: {
      scheduler: Scheduler;
      /** Whether the call is active and its provider connected. */
      ready: () => boolean;
      play: () => void;
    },
  ) {}

  /** The server confirmed that something was passed on. */
  confirm(): void {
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

  /** The provider connection is lost or paused. A waiting sound is dropped. */
  interrupt(): void {
    this.drop();
  }

  /** A new, finished or lost call keeps nothing of the last one. */
  reset(): void {
    this.drop();
    this.userSpeaking = this.modelSpeaking = false;
  }

  private drop(): void {
    this.expire?.();
    this.expire = undefined;
  }

  private flush(): void {
    if (!this.expire) return;
    if (!this.options.ready()) return this.drop();
    if (this.userSpeaking || this.modelSpeaking) return;
    this.drop();
    this.options.play();
  }
}
