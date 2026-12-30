import type { Scheduler } from '@ovh/core/contracts';
import {
  waitingGapMs,
  workingChainGapMs,
  workingDelayMs,
  workingGapMs,
} from '../audio/working-schedule';

interface Chain {
  /** The start of the gaps. */
  since: number;
  /** Since when nobody has spoken. The first delay counts from here. */
  open: number;
  lastTone?: number;
  endedAt?: number;
}

/** The tones of one wait, as milliseconds before the report. */
export interface WaitSummary {
  tones: number;
  firstAgoMs?: number;
  lastAgoMs?: number;
}

/**
 * Times the quiet tone while work runs or an answer is outstanding. A chain of model steps and
 * tool calls is one wait with thinning gaps; waiting for background work ticks evenly. Both share
 * one tone. Speech of either side always comes first.
 */
export class WorkingTone {
  /** The model's own work. */
  private chain: Chain | undefined;
  /** An answer from background work is outstanding. */
  private waiting = false;
  private silentSince = 0;
  /** Until then another call sound plays, so no tone sounds. */
  private coveredUntil = 0;
  private lastTone: number | undefined;
  private sounded: { tones: number; first?: number; last?: number } | undefined;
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
      report?: (wait: WaitSummary) => void;
    },
  ) {}

  /** The server's view of whether the model works and whether an answer is outstanding. */
  work(active: boolean, waiting = false): void {
    const changed = active !== !!this.thinking() || waiting !== this.waiting;
    const now = this.options.now();
    if (waiting && !this.waiting) this.silentSince = now;
    this.waiting = waiting;
    if (active) this.think(now);
    else if (this.chain) this.chain.endedAt ??= now;
    if (!active && !waiting) return this.end();
    if (changed) this.halt();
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

  /**
   * Another call sound plays for this long. A sounding tone fades, and a tone that is due
   * meanwhile is left out. The rhythm goes on.
   */
  cover(ms: number): void {
    this.silence?.();
    this.silence = undefined;
    this.coveredUntil = this.options.now() + ms;
  }

  /** The call stops listening for a moment. A sounding tone ends, the wait goes on. */
  interrupt(): void {
    this.quiet();
    this.reopen();
    this.schedule();
  }

  /** A new, finished or lost call keeps nothing of the last one. */
  reset(): void {
    this.userSpeaking = this.modelSpeaking = this.waiting = false;
    this.coveredUntil = 0;
    this.chain = this.lastTone = undefined;
    this.end();
  }

  private thinking(): Chain | undefined {
    return this.chain?.endedAt === undefined ? this.chain : undefined;
  }

  private think(now: number): void {
    const ended = this.chain?.endedAt;
    if (!this.chain || (ended !== undefined && now - ended > workingChainGapMs))
      this.chain = { since: now, open: now };
    delete this.chain.endedAt;
  }

  /** Nothing is outstanding any more. */
  private end(): void {
    this.quiet();
    const wait = this.sounded;
    this.sounded = undefined;
    if (!wait) return;
    const now = this.options.now();
    this.options.report?.({
      tones: wait.tones,
      ...(wait.first === undefined ? {} : { firstAgoMs: now - wait.first }),
      ...(wait.last === undefined ? {} : { lastAgoMs: now - wait.last }),
    });
  }

  private gate(speaking: boolean): void {
    if (speaking) return this.quiet();
    if (this.userSpeaking || this.modelSpeaking) return;
    this.reopen();
    this.quiet();
    this.schedule();
  }

  private reopen(): void {
    this.silentSince = this.options.now();
    if (this.chain) this.chain.open = this.silentSince;
  }

  private halt(): void {
    this.cancel?.();
    this.cancel = undefined;
  }

  private quiet(): void {
    this.halt();
    this.silence?.();
    this.silence = undefined;
  }

  private schedule(): void {
    const chain = this.thinking();
    if ((!chain && !this.waiting) || this.userSpeaking || this.modelSpeaking) return;
    const now = this.options.now();
    const open = chain ? chain.open : this.silentSince;
    const last = chain ? chain.lastTone : this.lastTone;
    const gap = chain ? workingGapMs(now - chain.since) : waitingGapMs;
    const due = Math.max(now, open + workingDelayMs, last === undefined ? now : last + gap);
    this.cancel = this.options.scheduler.after(due - now, () => this.tone());
  }

  private tone(): void {
    this.cancel = undefined;
    if (this.options.ready()) this.sound();
    else this.reopen();
    this.schedule();
  }

  private sound(): void {
    const now = this.options.now();
    this.lastTone = now;
    if (this.chain) this.chain.lastTone = now;
    if (now < this.coveredUntil) return;
    this.silence = this.options.play();
    const wait = (this.sounded ??= { tones: 0 });
    if (!this.silence) return;
    wait.tones++;
    wait.first ??= now;
    wait.last = now;
  }
}
