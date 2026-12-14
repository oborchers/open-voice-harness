import type { LiveUsageModality, LiveUsageTokens } from '@ovh/core/contracts';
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

export function geminiUsage(value: unknown, contextLimit?: number) {
  const usage = object(value);
  const prompt = number(usage['promptTokenCount']);
  const input = prompt ?? 0;
  const output = number(usage['responseTokenCount']) ?? 0;
  const thoughts = number(usage['thoughtsTokenCount']) ?? 0;
  const extra = Math.max(0, (number(usage['totalTokenCount']) ?? 0) - input - output - thoughts);
  const tokens = {
    input: modalityTokens(usage['promptTokensDetails'], input),
    output: modalityTokens(usage['responseTokensDetails'], output),
    thoughts,
  };
  const ratio = prompt !== undefined && contextLimit ? prompt / contextLimit : undefined;
  return {
    reporting: 'delta' as const,
    tokens,
    ...(ratio !== undefined && contextLimit
      ? {
          contextUsageRatio: Math.min(1, ratio),
          contextReading: { source: 'gemini-prompt-tokens' as const, ratio, limit: contextLimit },
        }
      : {}),
    estimatedUsd: estimatedUsd(tokens, extra),
    estimate: true,
    priceVersion: geminiPricing.version,
  };
}
