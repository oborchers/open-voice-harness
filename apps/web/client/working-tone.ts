import type { Scheduler } from '@ovh/core/contracts';
import { workingDelayMs, workingGapMs } from '../audio/working-schedule';

/** Times the quiet tone while work runs. Speech of either side always comes first. */
export class WorkingTone {
  private working = false;
  private since = 0;
  private lastTone: number | undefined;
  private userSpeaking = false;
  private modelSpeaking = false;
  private due = 0;
  private cancel: (() => void) | undefined;
  private silence: (() => void) | undefined;

  constructor(
    private readonly options: {
      scheduler: Scheduler;
      now: () => number;
      ready: () => boolean;
      play: () => (() => void) | undefined;
    },
  ) {}

  /** The server's view. A repeated `true` means new work joined, so the gaps start small again. */
  work(active: boolean): void {
    if (!active) return this.end();
    if (!this.working) this.lastTone = undefined;
    this.working = true;
    this.since = this.options.now();
    this.schedule();
  }

  user(speaking: boolean): void {
    this.userSpeaking = speaking;
    this.gate();
  }

  model(speaking: boolean): void {
    this.modelSpeaking = speaking;
    this.gate();
  }

  /** The work ended, or the client lost sight of it. */
  end(): void {
    this.working = false;
    this.quiet();
  }

  /** A new or finished call keeps nothing of the last one. */
  reset(): void {
    this.userSpeaking = this.modelSpeaking = false;
    this.end();
  }

  private gate(): void {
    if (this.userSpeaking || this.modelSpeaking) this.quiet();
    else if (!this.cancel) this.schedule();
  }

  private quiet(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.silence?.();
    this.silence = undefined;
  }

  private schedule(): void {
    if (!this.working || this.userSpeaking || this.modelSpeaking) return;
    const now = this.options.now();
    const gap = workingGapMs(now - this.since);
    if (gap === undefined) return;
    const earliest = this.lastTone === undefined ? now : this.lastTone + gap;
    const due = Math.max(now + workingDelayMs, earliest);
    // New work never postpones a tone that is already due, or quick calls would starve it.
    if (this.cancel && this.due <= due) return;
    this.cancel?.();
    this.due = due;
    this.cancel = this.options.scheduler.after(due - now, () => this.tone());
  }

  private tone(): void {
    this.cancel = undefined;
    const now = this.options.now();
    if (workingGapMs(now - this.since) === undefined) return;
    if (this.options.ready()) {
      this.lastTone = now;
      this.silence = this.options.play();
    }
    this.schedule();
  }
}
