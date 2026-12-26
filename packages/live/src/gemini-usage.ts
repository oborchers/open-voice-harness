import type { LiveEvent, LiveUsageModality, LiveUsageTokens } from '@ovh/core/contracts';
import { number, object } from './protocol';
import { isGeminiModel } from './gemini-models';

// USD per million tokens, Gemini Live standard pricing, checked 2026-12-24. Thinking is billed as
// text output. Pricing source and estimate limitations: examples/gemini-live/README.md.
export const geminiPricing = {
  version: '2026-12-24',
  source: 'Google Gemini Live standard pricing',
  rates: {
    inputTextUsdPerMillion: 0.75,
    inputAudioUsdPerMillion: 3,
    outputTextUsdPerMillion: 4.5,
    outputAudioUsdPerMillion: 12,
    cachedInputTextUsdPerMillion: 0.0375,
    cachedInputAudioUsdPerMillion: 0.15,
  },
};

type Usage = Omit<Extract<LiveEvent, { type: 'usage' }>, 'type' | 'providerGen'>;

interface Totals {
  input: number;
  output: number;
  thoughts: number;
  total: number;
  cached: number;
  inputBy: LiveUsageModality;
  outputBy: LiveUsageModality;
  cachedBy: LiveUsageModality;
}

const none = (): LiveUsageModality => ({ text: 0, audio: 0 });

function modalities(details: unknown): LiveUsageModality {
  const tokens = none();
  for (const value of Array.isArray(details) ? details : []) {
    const item = object(value);
    const count = number(item['tokens']) ?? 0;
    const modality = String(item['modality']).toLowerCase();
    if (modality === 'text') tokens.text += count;
    if (modality === 'audio') tokens.audio += count;
  }
  return tokens;
}

function totals(value: unknown): Totals {
  const usage = object(value);
  const count = (key: string) => number(usage[key]) ?? 0;
  return {
    input: count('total_input_tokens'),
    output: count('total_output_tokens'),
    thoughts: count('total_thought_tokens'),
    total: count('total_tokens'),
    cached: count('total_cached_tokens'),
    inputBy: modalities(usage['input_tokens_by_modality']),
    outputBy: modalities(usage['output_tokens_by_modality']),
    cachedBy: modalities(usage['cached_tokens_by_modality']),
  };
}

function since(now: Totals, before: Totals): Totals {
  const step = (a: number, b: number) => Math.max(0, a - b);
  const by = (a: LiveUsageModality, b: LiveUsageModality) => ({
    text: step(a.text, b.text),
    audio: step(a.audio, b.audio),
  });
  return {
    input: step(now.input, before.input),
    output: step(now.output, before.output),
    thoughts: step(now.thoughts, before.thoughts),
    total: step(now.total, before.total),
    cached: step(now.cached, before.cached),
    inputBy: by(now.inputBy, before.inputBy),
    outputBy: by(now.outputBy, before.outputBy),
    cachedBy: by(now.cachedBy, before.cachedBy),
  };
}

function classified(tokens: LiveUsageModality): number {
  return tokens.text + tokens.audio;
}

/** The cached share of the input, only when the report classifies all of it consistently. */
function cachedInput(step: Totals, model: string): LiveUsageModality | undefined {
  if (step.cached <= 0) return none();
  const { cachedBy, inputBy } = step;
  const consistent =
    model === 'gemini-live-1' &&
    classified(cachedBy) === step.cached &&
    classified(inputBy) === step.input &&
    cachedBy.text <= inputBy.text &&
    cachedBy.audio <= inputBy.audio;
  return consistent ? cachedBy : undefined;
}

function price({ input, output, thoughts }: LiveUsageTokens, cached: LiveUsageModality): number {
  const rates = geminiPricing.rates;
  return (
    ((input.text - cached.text) * rates.inputTextUsdPerMillion +
      (input.audio - cached.audio) * rates.inputAudioUsdPerMillion +
      cached.text * rates.cachedInputTextUsdPerMillion +
      cached.audio * rates.cachedInputAudioUsdPerMillion +
      (output.text + thoughts) * rates.outputTextUsdPerMillion +
      output.audio * rates.outputAudioUsdPerMillion) /
    1_000_000
  );
}

/** A safety allowance for the spending limit: unclassified tokens count at the highest rate. */
function limitEstimate(step: Totals, cached: LiveUsageModality): number {
  const input = Math.max(step.input, classified(step.inputBy));
  const output = Math.max(step.output, classified(step.outputBy));
  const extra = Math.max(0, step.total - input - output - step.thoughts);
  return price(
    {
      input: { text: step.inputBy.text, audio: input - step.inputBy.text },
      output: { text: step.outputBy.text, audio: output - step.outputBy.text + extra },
      thoughts: step.thoughts,
    },
    cached,
  );
}

function priced(step: Totals, model: string, cached: LiveUsageModality | undefined) {
  if (!isGeminiModel(model)) return {};
  const incomplete =
    classified(step.inputBy) < step.input ||
    classified(step.outputBy) < step.output ||
    step.total > step.input + step.output + step.thoughts;
  const tokens = {
    // Without the cached share the input cannot be priced at all.
    input: cached ? step.inputBy : none(),
    output: step.outputBy,
    thoughts: step.thoughts,
  };
  const known = classified(step.inputBy) + classified(step.outputBy) + step.thoughts > 0;
  return {
    // Without one classified token there is nothing to price, and no estimate of zero.
    ...(known
      ? { priceVersion: geminiPricing.version, estimatedUsd: price(tokens, cached ?? none()) }
      : {}),
    ...(incomplete || !cached ? { pricingGap: 'token_pricing_incomplete' as const } : {}),
  };
}

/** The input of one step is about the size of the context that the model read for it. */
function contextReading(input: number, limit: number | undefined) {
  if (!limit || input <= 0) return {};
  const ratio = input / limit;
  return {
    contextUsageRatio: Math.min(1, ratio),
    contextReading: { source: 'prompt-estimate' as const, ratio, limit },
  };
}

function usage(step: Totals, model: string, contextLimit?: number): Usage {
  const cached = cachedInput(step, model);
  return {
    reporting: 'delta',
    estimate: true,
    tokens: { input: step.inputBy, output: step.outputBy, thoughts: step.thoughts },
    inputTokens: step.input,
    outputTokens: step.output + step.thoughts,
    totalTokens: step.total,
    ...contextReading(step.input, contextLimit),
    ...priced(step, model, cached),
    limitEstimateUsd: limitEstimate(step, cached ?? none()),
  };
}

/** Gemini reports running totals of an interaction. Each report becomes the step since the last. */
export class GeminiUsage {
  private before = totals({});

  reset(): void {
    this.before = totals({});
  }

  report(value: unknown, model: string, contextLimit?: number): Usage | undefined {
    const now = totals(value);
    const step = since(now, this.before);
    this.before = now;
    return step.total || step.input || step.output ? usage(step, model, contextLimit) : undefined;
  }
}
