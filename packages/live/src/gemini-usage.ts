import type { LiveEvent, LiveUsageModality, LiveUsageTokens } from '@ovh/core/contracts';
import { number, object } from './protocol';

// USD per million tokens, Gemini 4 Live standard pricing, checked 2026-12-12.
// Pricing source and estimate limitations: examples/gemini-live/README.md.
export const pricedGeminiModel = 'gemini-4-live';
export const geminiPricing = {
  version: '2026-12-12',
  source: 'Google Gemini 4 Live standard pricing',
  rates: {
    inputTextUsdPerMillion: 0.75,
    inputAudioUsdPerMillion: 3,
    outputTextUsdPerMillion: 4.5,
    outputAudioUsdPerMillion: 12,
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

function price({ input, output }: LiveUsageTokens): number {
  const rates = geminiPricing.rates;
  return (
    (input.text * rates.inputTextUsdPerMillion +
      input.audio * rates.inputAudioUsdPerMillion +
      output.text * rates.outputTextUsdPerMillion +
      output.audio * rates.outputAudioUsdPerMillion) /
    1_000_000
  );
}

function classified(tokens: LiveUsageModality): number {
  return tokens.text + tokens.audio;
}

function measuredPricing(
  usage: ReturnType<typeof readings>,
  tokens: LiveUsageTokens,
  model: string,
): Partial<Usage> {
  if (model !== pricedGeminiModel) return {};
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
      ? { priceVersion: geminiPricing.version, estimatedUsd: price(tokens) }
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

function limitEstimate(tokens: LiveUsageTokens, usage: ReturnType<typeof readings>): number {
  const { prompt, response, total } = usage;
  const input = Math.max(prompt ?? 0, classified(tokens.input));
  const output = Math.max(response ?? 0, classified(tokens.output));
  const extra = Math.max(tokens.thoughts, (total ?? 0) - input - output);
  // Preserve the spending limit's conservative allowance for unclassified tokens.
  return price({
    input: { ...tokens.input, audio: input - tokens.input.text },
    output: { ...tokens.output, audio: output - tokens.output.text + extra },
    thoughts: 0,
  });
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
  const cached = number(usage['cachedContentTokenCount']) ?? 0;
  const pricedTokens = cached > 0 ? { ...tokens, input: { text: 0, audio: 0 } } : tokens;
  return {
    ...report,
    ...observedTokens(reported, tokens),
    ...(ratio !== undefined && contextLimit
      ? {
          contextUsageRatio: Math.min(1, ratio),
          contextReading: { source: 'prompt-estimate' as const, ratio, limit: contextLimit },
        }
      : {}),
    ...measuredPricing(reported, pricedTokens, model),
    limitEstimateUsd: limitEstimate(tokens, reported),
  };
}
