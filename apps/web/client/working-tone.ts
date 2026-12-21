import type { Scheduler } from '@ovh/core/contracts';
import { workingChainGapMs, workingDelayMs, workingGapMs } from '../audio/working-schedule';

interface Chain {
  /** The start of the gaps. */
  since: number;
  /** Since when nobody has spoken. The first delay counts from here. */
  open: number;
  lastTone?: number;
  endedAt?: number;
}

/**
 * Times the quiet tone while work runs. A chain of model steps and tool calls is one wait.
 * Speech of either side always comes first.
 */
export class WorkingTone {
  private chain: Chain | undefined;
  private userSpeaking = false;
  private modelSpeaking = false;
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

  /** The server's view of whether work runs right now. */
  work(active: boolean): void {
    if (!active) return this.pause();
    const now = this.options.now();
    const ended = this.chain?.endedAt;
    if (!this.chain || (ended !== undefined && now - ended > workingChainGapMs))
      this.chain = { since: now, open: now };
    delete this.chain.endedAt;
    if (!this.cancel) this.schedule();
  }

  user(speaking: boolean): void {
    this.userSpeaking = speaking;
    // A request after the work has ended is a new wait, however soon it follows.
    if (speaking && this.chain?.endedAt !== undefined) this.chain = undefined;
    this.gate(speaking);
  }

  model(speaking: boolean): void {
    const spoke = this.modelSpeaking;
    this.modelSpeaking = speaking;
    if (spoke !== speaking) this.gate(speaking);
  }

  /** The call stops listening for a moment. A sounding tone ends, the wait goes on. */
  interrupt(): void {
    this.quiet();
    if (this.chain) this.chain.open = this.options.now();
    this.schedule();
  }

  /** A new, finished or lost call keeps nothing of the last one. */
  reset(): void {
    this.userSpeaking = this.modelSpeaking = false;
    this.chain = undefined;
    this.quiet();
  }

  private pause(): void {
    if (this.chain) this.chain.endedAt ??= this.options.now();
    this.quiet();
  }

  private gate(speaking: boolean): void {
    if (speaking) return this.quiet();
    if (this.userSpeaking || this.modelSpeaking) return;
    if (this.chain) this.chain.open = this.options.now();
    this.quiet();
    this.schedule();
  }

  private quiet(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.silence?.();
    this.silence = undefined;
  }

  private schedule(): void {
    const chain = this.chain;
    if (!chain || chain.endedAt !== undefined || this.userSpeaking || this.modelSpeaking) return;
    const now = this.options.now();
    const gap = workingGapMs(now - chain.since);
    const spaced = chain.lastTone === undefined ? now : chain.lastTone + gap;
    const due = Math.max(now, chain.open + workingDelayMs, spaced);
    this.cancel = this.options.scheduler.after(due - now, () => this.tone(chain));
  }

  private tone(chain: Chain): void {
    this.cancel = undefined;
    const now = this.options.now();
    if (this.options.ready()) {
      chain.lastTone = now;
      this.silence = this.options.play();
    } else chain.open = now;
    this.schedule();
  }
}
