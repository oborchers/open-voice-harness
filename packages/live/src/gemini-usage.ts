import type { LiveEvent, LiveUsageModality, LiveUsageTokens } from '@ovh/core/contracts';
import { number, object } from './protocol';

// USD per million tokens, Gemini 4 Live standard pricing, checked 2026-12-12.
// Pricing source and estimate limitations: examples/gemini-live/README.md.
export const geminiPricing = {
  version: '2026-12-12',
  rates: {
    inputTextUsdPerMillion: 0.75,
    inputAudioUsdPerMillion: 3,
    outputTextUsdPerMillion: 4.5,
    outputAudioUsdPerMillion: 12,
  },
};

function modalityTokens(details: unknown, total: number): LiveUsageModality {
  let text = 0;
  let audio = 0;
  for (const value of Array.isArray(details) ? details : []) {
    const item = object(value);
    const count = number(item['tokenCount']) ?? 0;
    if (item['modality'] === 'TEXT') text += count;
    else audio += count;
  }
  return { text, audio: Math.max(audio, total - text) };
}

function estimatedUsd(tokens: LiveUsageTokens, extra: number): number {
  const { input, output, thoughts } = tokens;
  const rates = geminiPricing.rates;
  return (
    (input.text * rates.inputTextUsdPerMillion +
      input.audio * rates.inputAudioUsdPerMillion +
      output.text * rates.outputTextUsdPerMillion +
      (output.audio + thoughts + extra) * rates.outputAudioUsdPerMillion) /
    1_000_000
  );
}

export function geminiUsage(
  value: unknown,
  contextLimit?: number,
): Omit<Extract<LiveEvent, { type: 'usage' }>, 'type' | 'providerGen'> {
  const usage = object(value);
  const prompt = number(usage['promptTokenCount']);
  const response = number(usage['responseTokenCount']);
  const thinking = number(usage['thoughtsTokenCount']);
  const total = number(usage['totalTokenCount']);
  const report = {
    reporting: 'delta' as const,
    estimate: true,
    priceVersion: geminiPricing.version,
  };
  if ([prompt, response, thinking, total].every((count) => count === undefined)) return report;
  const input = prompt ?? 0;
  const output = response ?? 0;
  const thoughts = thinking ?? 0;
  const extra = Math.max(0, (total ?? 0) - input - output - thoughts);
  const tokens = {
    input: modalityTokens(usage['promptTokensDetails'], input),
    output: modalityTokens(usage['responseTokensDetails'], output),
    thoughts,
  };
  const ratio = prompt !== undefined && contextLimit ? prompt / contextLimit : undefined;
  return {
    ...report,
    tokens,
    ...(ratio !== undefined && contextLimit
      ? {
          contextUsageRatio: Math.min(1, ratio),
          contextReading: { source: 'prompt-estimate' as const, ratio, limit: contextLimit },
        }
      : {}),
    estimatedUsd: estimatedUsd(tokens, extra),
  };
}
