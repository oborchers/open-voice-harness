import type { JsonValue, Scheduler } from '@ovh/core/contracts';
import { number, object } from './protocol';

// USD per million tokens, Gemini 4 Live standard pricing, checked 2026-12-12.
// Pricing source and estimate limitations: examples/gemini-experimental/README.md.
export const geminiPricing = {
  version: '2026-12-12',
  rates: {
    inputTextUsdPerMillion: 0.75,
    inputAudioUsdPerMillion: 3,
    outputTextUsdPerMillion: 4.5,
    outputAudioUsdPerMillion: 12,
  },
};

function modalityCost(
  details: unknown,
  total: number,
  textRate: number,
  audioRate: number,
): number {
  let covered = 0,
    cost = 0;
  for (const value of Array.isArray(details) ? details : []) {
    const item = object(value),
      count = number(item['tokenCount']) ?? 0;
    covered += count;
    cost += count * (item['modality'] === 'TEXT' ? textRate : audioRate);
  }
  return (cost + Math.max(0, total - covered) * audioRate) / 1_000_000;
}

/** One server owns the test allowance across provider and conversation replacements. */
export class GeminiBudget {
  private started = false;
  private cancel: (() => void) | undefined;
  private stopped: 'time_limit' | 'cost_limit' | undefined;
  private usd = 0;
  private readonly listeners = new Set<(reason: 'time_limit' | 'cost_limit') => void>();
  constructor(private readonly scheduler: Scheduler) {}
  subscribe(listener: (reason: 'time_limit' | 'cost_limit') => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private limit(reason: 'time_limit' | 'cost_limit'): void {
    this.listeners.forEach((listener) => listener(reason));
  }
  close(): void {
    this.cancel?.();
    this.listeners.clear();
  }
  start(): boolean {
    if (this.stopped) {
      this.limit(this.stopped);
      return false;
    }
    if (!this.started) {
      this.started = true;
      this.cancel = this.scheduler.after(600_000, () => this.stop('time_limit'));
    }
    return true;
  }
  usage(value: unknown): { [key: string]: JsonValue } {
    const usage = object(value);
    const input = number(usage['promptTokenCount']) ?? 0;
    const output = number(usage['responseTokenCount']) ?? 0;
    const thoughts = number(usage['thoughtsTokenCount']) ?? 0;
    const extra = Math.max(0, (number(usage['totalTokenCount']) ?? 0) - input - output - thoughts);
    const estimatedTurnUsd =
      modalityCost(
        usage['promptTokensDetails'],
        input,
        geminiPricing.rates.inputTextUsdPerMillion,
        geminiPricing.rates.inputAudioUsdPerMillion,
      ) +
      modalityCost(
        usage['responseTokensDetails'],
        output,
        geminiPricing.rates.outputTextUsdPerMillion,
        geminiPricing.rates.outputAudioUsdPerMillion,
      ) +
      ((thoughts + extra) * geminiPricing.rates.outputAudioUsdPerMillion) / 1_000_000;
    this.usd += estimatedTurnUsd;
    return {
      estimatedTurnUsd,
      provider: 'gemini-live',
      promptTokens: input,
      responseTokens: output,
      thoughtsTokens: thoughts,
      estimatedUsd: this.usd,
      limitUsd: 1,
      maxSessionSeconds: 600,
      usageMetadata: JSON.parse(JSON.stringify(usage)) as JsonValue,
    };
  }
  check(): void {
    if (this.usd >= 1) this.stop('cost_limit');
  }
  private stop(reason: 'time_limit' | 'cost_limit'): void {
    if (this.stopped) return;
    this.stopped = reason;
    this.cancel?.();
    this.limit(reason);
  }
}
