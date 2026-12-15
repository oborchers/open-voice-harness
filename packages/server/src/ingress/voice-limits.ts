import type { Store } from '@ovh/core';
import type { LiveEvent, ResolvedLive, Scheduler, SessionId } from '@ovh/core/contracts';

type LimitReason = 'time_limit' | 'cost_limit';
export interface LiveSpend {
  usd: number;
}

export class VoiceLimits {
  private cancel: (() => void) | undefined;
  private since: number | undefined;
  private reportedUsd = 0;
  private readonly maxUsd: number;
  private readonly rate: number;
  private costDeadline: boolean = false;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      resolved: ResolvedLive;
      spend?: LiveSpend | undefined;
      scheduler: Scheduler;
    },
    private readonly stop: (reason: 'limit' | 'cost_limit') => void,
  ) {
    this.maxUsd = options.resolved.maxCostUsd || Infinity;
    this.rate = (options.resolved.billing?.usdPerMinute ?? 0) / 60_000;
  }
  remaining(): number {
    const { resolved, store, sessionId } = this.options;
    return (resolved.maxSessionSeconds || Infinity) * 1000 - store.voice.budget(sessionId, false);
  }
  private limit(reason: LimitReason): void {
    this.options.store.recordEvent(this.options.sessionId, 'live.sessionLimit', { reason });
    this.stop(reason === 'time_limit' ? 'limit' : reason);
  }
  available(): boolean {
    return (this.options.spend?.usd ?? 0) < this.maxUsd;
  }
  open(remaining: number): void {
    const { spend, scheduler, store, sessionId } = this.options;
    this.reportedUsd = 0;
    store.voice.budget(sessionId, true);
    const costMs =
      spend && this.rate > 0 && this.maxUsd < Infinity
        ? (this.maxUsd - spend.usd) / this.rate
        : Infinity;
    if (costMs < Infinity) this.since = store.voice.now();
    const timeout = Math.min(remaining, costMs);
    if (timeout < Infinity)
      this.cancel = scheduler.after(Math.max(1, Math.ceil(timeout)), () => {
        this.costDeadline = costMs <= remaining;
        this.limit(costMs <= remaining ? 'cost_limit' : 'time_limit');
      });
  }
  usage(event: LiveEvent): void {
    const { spend } = this.options;
    if (event.type !== 'usage' || !spend || this.maxUsd === Infinity) return;
    const estimate = event.limitEstimateUsd ?? event.estimatedUsd;
    if (this.rate > 0 || estimate === undefined || !Number.isFinite(estimate) || estimate <= 0)
      return;
    if (event.reporting === 'delta') spend.usd += estimate;
    else {
      spend.usd += Math.max(0, estimate - this.reportedUsd);
      this.reportedUsd = Math.max(this.reportedUsd, estimate);
    }
    if (!this.available()) this.limit('cost_limit');
  }
  close(): void {
    this.cancel?.();
    this.cancel = undefined;
    const { spend, store } = this.options;
    if (spend && this.since !== undefined) {
      spend.usd += Math.max(0, store.voice.now() - this.since) * this.rate;
      if (this.costDeadline) spend.usd = Math.max(spend.usd, this.maxUsd);
      this.since = undefined;
      this.costDeadline = false;
    }
  }
}
