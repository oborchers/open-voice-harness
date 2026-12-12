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
  private cancelTimeout: (() => void) | undefined;
  private abort: AbortController | undefined;
  private stopped = true;
  private epoch = 0;
  private dirtyAt: number | undefined;
  private attemptedAt = -Infinity;
  private retryAt = -Infinity;
  private failures = 0;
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
  start(): void {
    this.stopped = false;
    this.changed();
  }
  transcript(role: HistoryItem['role'], text: string): void {
    this.options.store.conversation.append(this.options.id, role, text);
    this.changed();
  }
  refresh(): void {
    this.changed();
  }
  private now(): number {
    return this.options.store.voice.now();
  }
  private changed(): void {
    if (this.stopped || this.abort) return;
    const { store, id, config, scheduler } = this.options;
    if (!store.conversation.hasPending(id)) return;
    this.dirtyAt ??= this.now();
    const interval = (config.intervalSeconds ?? 60) * 1000;
    const due = Math.max(
      this.attemptedAt + interval,
      this.retryAt,
      Math.min(this.now() + (config.debounceSeconds ?? 5) * 1000, this.dirtyAt + interval),
    );
    this.cancel?.();
    this.cancel = scheduler.after(Math.max(0, due - this.now()), () => {
      void this.run();
    });
  }
  private budget(quote: number): number | undefined {
    const { store, id, config } = this.options;
    if (!Number.isFinite(quote) || quote < 0) throw new Error('Invalid summary quote');
    const charge = store.conversation.reserve(quote, config.maxUsdPerHour ?? 0.05);
    if (charge === undefined) {
      if (store.conversation.stale(id)) {
        store.recordEvent(id, 'summary.budget_exhausted', { currency: 'USD' });
      }
    }
    return charge;
  }
  private async request(material: ExternalEnvelope): Promise<unknown> {
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const timeout = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Summary aborted')), { once: true });
      this.cancelTimeout = this.options.scheduler.after(15000, () => this.abort?.abort());
    });
    return Promise.race([this.options.model.summarize(material, signal), timeout]);
  }
  private async run(): Promise<void> {
    const { store, id, pricing } = this.options;
    const epoch = this.epoch;
    this.cancel = undefined;
    this.attemptedAt = this.now();
    this.dirtyAt = undefined;
    const entries = store.conversation.pending(id);
    const through = entries.at(-1)?.sequence;
    if (through === undefined) return;
    let charge: number | undefined;
    try {
      const material = internalEnvelope({
        id: `summary_input_${through}`,
        time: new Date(this.now()).toISOString(),
        text: JSON.stringify({
          previous: store.conversation.read(id).summary,
          maxCharacters: this.options.config.maxCharacters ?? 6000,
          journalTruncated: store.conversation.read(id).journalTruncated,
          entries,
          assistantPlayback:
            'unknown; assistant text is generated output, never proof it was heard',
        }),
      });
      const quote = pricing.quote(material);
      charge = this.budget(quote);
      if (charge === undefined) return;
      const result = parseSummaryResult(await this.request(material));
      if (this.stopped || epoch !== this.epoch) return;
      const actual = pricing.cost(result.usage);
      if (!Number.isFinite(actual) || actual < 0 || actual > quote)
        throw new Error('Summary exceeded quote');
      this.failures = 0;
      this.retryAt = -Infinity;
      store.conversation.save(
        id,
        through,
        result.summary,
        this.options.config.maxCharacters ?? 6000,
      );
      store.conversation.settle(charge, actual);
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
        this.cancelTimeout?.();
        this.cancelTimeout = undefined;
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
      this.failures++;
      this.retryAt =
        this.now() +
        Math.min(
          900000,
          (this.options.config.intervalSeconds ?? 60) * 1000 * 2 ** Math.min(this.failures, 5),
        );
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
    this.cancelTimeout?.();
    this.abort?.abort();
    this.abort = undefined;
  }
}
