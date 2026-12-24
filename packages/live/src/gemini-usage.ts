import type { LiveEvent, LiveUsageModality, LiveUsageTokens } from '@ovh/core/contracts';
import { number, object } from './protocol';
import { isGeminiModel } from './gemini-models';

// USD per million tokens, Gemini Live standard pricing, checked 2026-12-24. Cached input rates
// apply to gemini-live-1 only. Pricing source and estimate limitations: examples/gemini-live/README.md.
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

function counts(details: unknown) {
  const tokens: LiveUsageModality = { text: 0, audio: 0 };
  let total: number | undefined;
  for (const value of Array.isArray(details) ? details : []) {
    const item = object(value);
    const count = number(item['tokenCount']);
    if (count === undefined) continue;
    total = (total ?? 0) + count;
    if (item['modality'] === 'TEXT') tokens.text += count;
    if (item['modality'] === 'AUDIO') tokens.audio += count;
  }
  return { tokens, total };
}

type Usage = Omit<Extract<LiveEvent, { type: 'usage' }>, 'type' | 'providerGen'>;

function classified(tokens: LiveUsageModality): number {
  return tokens.text + tokens.audio;
}

const nothingCached: LiveUsageModality = { text: 0, audio: 0 };

/** The cached share of the input, only when the report classifies all of it consistently. */
function cachedInput(
  usage: Record<string, unknown>,
  input: LiveUsageModality,
  model: string,
): LiveUsageModality | undefined {
  const cached = number(usage['cachedContentTokenCount']) ?? 0;
  if (cached <= 0) return nothingCached;
  if (model !== 'gemini-live-1') return;
  const { tokens, total } = counts(usage['cacheTokensDetails']);
  const consistent =
    total === cached &&
    classified(tokens) === cached &&
    classified(input) === number(usage['promptTokenCount']) &&
    tokens.text <= input.text &&
    tokens.audio <= input.audio;
  return consistent ? tokens : undefined;
}

function price({ input, output }: LiveUsageTokens, cached: LiveUsageModality): number {
  const rates = geminiPricing.rates;
  return (
    ((input.text - cached.text) * rates.inputTextUsdPerMillion +
      (input.audio - cached.audio) * rates.inputAudioUsdPerMillion +
      cached.text * rates.cachedInputTextUsdPerMillion +
      cached.audio * rates.cachedInputAudioUsdPerMillion +
      output.text * rates.outputTextUsdPerMillion +
      output.audio * rates.outputAudioUsdPerMillion) /
    1_000_000
  );
}

function measuredPricing(
  usage: ReturnType<typeof readings>,
  tokens: LiveUsageTokens,
  cached: LiveUsageModality,
  model: string,
): Partial<Usage> {
  if (!isGeminiModel(model)) return {};
  const { prompt, response, thinking, total } = usage;
  const input = classified(tokens.input);
  const output = classified(tokens.output);
  const zero = total === 0 || (prompt === 0 && response === 0);
  const incomplete =
    input < (prompt ?? 0) ||
    output < (response ?? 0) ||
    (thinking ?? 0) > 0 ||
    (total ?? 0) > input + output;
  return {
    ...(input + output > 0 || (zero && !incomplete)
      ? {
          priceVersion: geminiPricing.version,
          estimatedUsd: price(tokens, cached),
        }
      : {}),
    ...(incomplete ? { pricingGap: 'token_pricing_incomplete' } : {}),
  };
}

function readings(
  usage: Record<string, unknown>,
  input: number | undefined,
  output: number | undefined,
) {
  return {
    prompt: number(usage['promptTokenCount']) ?? input,
    response: number(usage['responseTokenCount']) ?? output,
    thinking: number(usage['thoughtsTokenCount']),
    total: number(usage['totalTokenCount']),
  };
}

function observedTokens(
  { prompt, response, thinking, total }: ReturnType<typeof readings>,
  tokens: LiveUsageTokens,
): Partial<Usage> {
  const hasDetails = classified(tokens.input) + classified(tokens.output) > 0;
  return {
    ...(hasDetails || thinking !== undefined ? { tokens } : {}),
    ...(prompt === undefined ? {} : { inputTokens: prompt }),
    ...(response === undefined && thinking === undefined
      ? {}
      : { outputTokens: (response ?? 0) + (thinking ?? 0) }),
    ...(total === undefined ? {} : { totalTokens: total }),
  };
}

function limitEstimate(
  tokens: LiveUsageTokens,
  usage: ReturnType<typeof readings>,
  cached: LiveUsageModality,
): number {
  const { prompt, response, total } = usage;
  const input = Math.max(prompt ?? 0, classified(tokens.input));
  const output = Math.max(response ?? 0, classified(tokens.output));
  const extra = Math.max(tokens.thoughts, (total ?? 0) - input - output);
  // Preserve the spending limit's conservative allowance for unclassified tokens.
  return price(
    {
      input: { ...tokens.input, audio: input - tokens.input.text },
      output: { ...tokens.output, audio: output - tokens.output.text + extra },
      thoughts: 0,
    },
    cached,
  );
}

export function geminiUsage(value: unknown, model: string, contextLimit?: number): Usage {
  const usage = object(value);
  const input = counts(usage['promptTokensDetails']);
  const output = counts(usage['responseTokensDetails']);
  const reported = readings(usage, input.total, output.total);
  const { prompt, response, thinking, total } = reported;
  const tokens = { input: input.tokens, output: output.tokens, thoughts: thinking ?? 0 };
  const report = { reporting: 'delta' as const, estimate: true };
  if ([prompt, response, thinking, total].every((count) => count === undefined)) return report;
  const contextPrompt = number(usage['promptTokenCount']);
  const ratio =
    contextPrompt !== undefined && contextLimit ? contextPrompt / contextLimit : undefined;
  const cached = cachedInput(usage, input.tokens, model);
  // Without the cached share the input cannot be priced at all.
  const priced = cached ? tokens : { ...tokens, input: nothingCached };
  return {
    ...report,
    ...observedTokens(reported, tokens),
    ...(ratio !== undefined && contextLimit
      ? {
          contextUsageRatio: Math.min(1, ratio),
          contextReading: { source: 'prompt-estimate' as const, ratio, limit: contextLimit },
        }
      : {}),
    ...measuredPricing(reported, priced, cached ?? nothingCached, model),
    limitEstimateUsd: limitEstimate(tokens, reported, cached ?? nothingCached),
  };
}
