import { internalEnvelope, parseSummaryResult } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  ConversationSummarizer,
  ExternalEnvelope,
  HistoryItem,
  Scheduler,
  SessionId,
  SummaryConfig,
  SummaryUsage,
} from '@ovh/core/contracts';

export interface SummaryPricing {
  model: string;
  quote(input: ExternalEnvelope): number;
  cost(usage: SummaryUsage): number;
}
/** Background work never delays provider startup, audio or recovery. */
export class ConversationSummaryWorker {
  private cancel: (() => void) | undefined;
  private abort: AbortController | undefined;
  private stopped = true;
  private waitingForUser = false;
  private epoch = 0;
  private dirtyAt: number | undefined;
  private attemptedAt = -Infinity;
  private retryAt = -Infinity;
  private failures = 0;
  private more = false;
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      model: ConversationSummarizer;
      pricing: SummaryPricing;
      scheduler: Scheduler;
      config: SummaryConfig;
    },
  ) {}
  start(waitForUser = false): void {
    this.stopped = false;
    this.waitingForUser = waitForUser;
    this.changed();
  }
  transcript(role: HistoryItem['role'], text: string): void {
    this.options.store.conversation.append(this.options.id, role, text);
    this.changed();
  }
  refresh(userInput = true): void {
    if (this.waitingForUser && !userInput) return;
    this.waitingForUser = false;
    if (this.retryAt === Infinity) this.retryAt = -Infinity;
    this.changed();
  }
  private now(): number {
    return this.options.store.voice.now();
  }
  private changed(): void {
    if (this.stopped || this.waitingForUser || this.abort || this.retryAt === Infinity) return;
    const { store, id, config, scheduler } = this.options;
    if (!store.conversation.hasPending(id)) return;
    this.dirtyAt ??= this.now();
    const now = this.now();
    const interval = (config.intervalSeconds ?? 0) * 1000;
    const debounce = (config.debounceSeconds ?? 5) * 1000;
    const due = this.failures
      ? this.retryAt
      : Math.max(
          this.attemptedAt + interval,
          this.retryAt,
          this.more ? now : Math.min(now + debounce, this.dirtyAt + (interval || 60_000)),
        );
    this.cancel?.();
    this.cancel = scheduler.after(Math.max(0, due - this.now()), () => {
      void this.run();
    });
  }
  private budget(quote: number, limit: number): number | undefined {
    const { store, id } = this.options;
    if (!Number.isFinite(quote) || quote < 0) throw new Error('Invalid summary quote');
    const charge = store.conversation.reserve(quote, limit);
    if (charge === undefined) {
      if (store.conversation.stale(id)) {
        store.recordEvent(id, 'summary.budget_exhausted', { currency: 'USD' });
      }
    }
    return charge;
  }
  private material(entries: ReturnType<Store['conversation']['pending']>) {
    const { store, id, model } = this.options;
    const memory = store.conversation.read(id);
    const time = new Date(this.now()).toISOString();
    const envelope = (size: number) => {
      const turns: { role: HistoryItem['role']; text: string }[] = [];
      for (const entry of entries.slice(0, size)) {
        const previous = turns.at(-1);
        if (previous?.role === entry.role) previous.text += entry.text;
        else turns.push({ role: entry.role, text: entry.text });
      }
      return internalEnvelope({
        id: `summary_input_${entries[size - 1]!.sequence}`,
        time,
        text: JSON.stringify({
          previous: memory.summary,
          journalTruncated: memory.journalTruncated,
          entries: turns,
          assistantPlayback:
            'unknown; assistant text is generated output, never proof it was heard',
        }),
      });
    };
    let count = entries.length;
    let input = envelope(count);
    if (model.fits && !model.fits(input)) {
      let low = 0;
      let high = count;
      while (high - low > 1) {
        const middle = Math.floor((high + low) / 2);
        if (model.fits(envelope(middle))) low = middle;
        else high = middle;
      }
      if (!low) throw new Error('Summary context cannot fit the next journal entry');
      count = low;
      input = envelope(count);
    }
    return { input, through: entries[count - 1]!.sequence };
  }
  private async run(): Promise<void> {
    const { store, id, pricing, config, model } = this.options;
    const epoch = this.epoch;
    this.cancel = undefined;
    this.attemptedAt = this.now();
    this.dirtyAt = undefined;
    this.more = false;
    const entries = store.conversation.pending(id);
    if (!entries.length) return;
    let through = entries[0]!.sequence;
    let charge: number | undefined;
    try {
      const material = this.material(entries);
      through = material.through;
      const limit = config.maxUsdPerHour;
      if (limit !== undefined) {
        charge = this.budget(pricing.quote(material.input), limit);
        if (charge === undefined) {
          this.retryAt = this.now() + (config.intervalSeconds ?? 60) * 1000;
          return;
        }
      }
      this.abort = new AbortController();
      const result = parseSummaryResult(await model.summarize(material.input, this.abort.signal));
      if (this.stopped || epoch !== this.epoch) return;
      const actual = pricing.cost(result.usage);
      if (!Number.isFinite(actual) || actual < 0) throw new Error('Invalid summary cost');
      this.failures = 0;
      this.retryAt = -Infinity;
      store.conversation.save(id, through, result.summary);
      this.more = through < entries.at(-1)!.sequence;
      if (charge !== undefined) store.conversation.settle(charge, actual);
      store.recordEvent(id, 'summary.updated', {
        through,
        model: pricing.model,
        ...result.usage,
        usd: actual,
      });
    } catch (error) {
      this.failed(error, charge, through, epoch);
    } finally {
      if (epoch === this.epoch) {
        this.abort = undefined;
        this.changed();
      }
    }
  }
  private failed(error: unknown, charge: number | undefined, through: number, epoch: number): void {
    const { store, id, pricing } = this.options;
    if (!this.stopped && epoch === this.epoch) {
      const notSent = error instanceof Error && 'chargeable' in error && error.chargeable === false;
      if (notSent && charge !== undefined) store.conversation.settle(charge, 0);
      const retry = error as { retryable?: boolean; retryAfterMs?: number } | null;
      this.failures++;
      this.retryAt =
        retry?.retryable === false
          ? Infinity
          : this.now() + (retry?.retryAfterMs ?? 1000 * 2 ** Math.min(this.failures - 1, 6));
      store.recordEvent(id, 'summary.failed', {
        through,
        model: pricing.model,
        code: notSent ? 'not_sent' : 'unknown',
      });
    }
  }
  close(): void {
    this.stopped = true;
    this.epoch++;
    this.cancel?.();
    this.abort?.abort();
    this.abort = undefined;
  }
}
