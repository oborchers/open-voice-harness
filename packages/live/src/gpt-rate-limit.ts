import type { Scheduler } from '@ovh/core/contracts';
import { object, text } from './protocol';

/** A minute limit clears by waiting, so a delegation is continued several times. */
const maximumRetries = 4;
const maximumWaitMs = 60_000;
const unnamedWaitMs = 5000;
export const rateRetryEvent = 'rate_retry_';

/** How long the provider asks to wait, or undefined when the refusal is no rate limit. */
export function rateLimitWait(response: unknown): number | undefined {
  const error = object(object(response)['error']);
  const message = text(error['message']);
  if (error['code'] !== 'rate_limit_exceeded' && !/rate limit reached/i.test(message)) return;
  const named = /try again in (?:(\d+)m(?!s))?\s*(?:([\d.]+)(ms|s))?/i.exec(message);
  const [, minutes, amount, unit] = named ?? [];
  const wait =
    Number(minutes ?? 0) * 60_000 + Number(amount ?? 0) * (unit?.toLowerCase() === 's' ? 1000 : 1);
  return Math.min(maximumWaitMs, wait > 0 ? Math.ceil(wait) : unnamedWaitMs);
}

interface Recovery {
  scheduler: Scheduler | undefined;
  /** Asks the backend to continue. False when the command could not be sent. */
  resume(eventId: string): boolean;
  failed(delegationId: string): void;
}

/**
 * A rate limit refuses a whole response before its tools run. The backend keeps the results
 * already sent, so asking again after the named wait repeats no effect.
 */
export class RateLimitRetry {
  private readonly tries = new Map<string, number>();
  private readonly waiting = new Map<string, () => void>();
  private readonly sent = new Map<string, string>();
  private sequence = 0;
  constructor(private readonly recovery: Recovery) {}

  /** A waiting delegation still works on the caller's request. */
  get working(): boolean {
    return this.waiting.size > 0;
  }

  responseFailed(delegationId: string, response: unknown): void {
    const tries = this.tries.get(delegationId) ?? 0;
    const wait = rateLimitWait(response);
    if (wait === undefined) {
      if (tries) this.giveUp(delegationId);
      return;
    }
    const { scheduler } = this.recovery;
    if (!scheduler || tries >= maximumRetries) return this.giveUp(delegationId);
    this.tries.set(delegationId, tries + 1);
    this.cancel(delegationId);
    this.waiting.set(
      delegationId,
      scheduler.after(wait, () => this.retry(delegationId)),
    );
  }

  /** The provider went on by itself, so a waiting retry would ask twice. */
  responseCreated(delegationId: string): void {
    this.cancel(delegationId);
  }

  /** The delegation ended: completed, cancelled or incomplete. */
  settled(delegationId: string): void {
    this.cancel(delegationId);
    this.tries.delete(delegationId);
    // A late refusal of an earlier retry concerns nothing any more.
    for (const [eventId, owner] of this.sent) if (owner === delegationId) this.sent.delete(eventId);
  }

  /** The provider refuses the command itself, so asking again cannot help. */
  rejected(eventId: string): void {
    const delegationId = this.sent.get(eventId);
    if (delegationId !== undefined) this.giveUp(delegationId);
  }

  close(): void {
    for (const cancel of this.waiting.values()) cancel();
    this.waiting.clear();
    this.tries.clear();
    this.sent.clear();
  }

  private retry(delegationId: string): void {
    this.waiting.delete(delegationId);
    const eventId = rateRetryEvent + ++this.sequence;
    this.sent.set(eventId, delegationId);
    if (!this.recovery.resume(eventId)) this.giveUp(delegationId);
  }

  private cancel(delegationId: string): void {
    this.waiting.get(delegationId)?.();
    this.waiting.delete(delegationId);
  }

  private giveUp(delegationId: string): void {
    this.settled(delegationId);
    this.recovery.failed(delegationId);
  }
}
