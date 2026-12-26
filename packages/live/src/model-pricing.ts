// Standard USD per million tokens, checked 2026-12-18 for every OpenAI entry below.
// Order: input, cached input, 30-minute cache write, output.
// https://developers.openai.com/api/docs/pricing
// Above 272K input tokens (including cache), input/cache x2 and output x1.5.
const rates: Record<string, readonly [number, number, number, number]> = {
  'gpt-6-luna': [0.1, 0.01, 0.125, 0.5],
  'gpt-6.1-terra': [1, 0.05, 1.25, 5],
  'gpt-6.2-sol': [2, 0.1, 2.5, 10],
  'gpt-6.3-astra': [8, 0.4, 10, 40],
  // https://developers.openai.com/api/docs/models/gpt-6-astra
  'gpt-6-astra': [10, 1, 12.5, 50],
  // https://developers.openai.com/api/docs/models/gpt-6.2-astra
  'gpt-6.2-astra': [8, 0.4, 10, 40],
  // https://developers.openai.com/api/docs/models/gpt-6.1-sol
  'gpt-6.1-sol': [2, 0.1, 2.5, 10],
  // https://developers.openai.com/api/docs/models/gpt-6-sol
  'gpt-6-sol': [2, 0.2, 2.5, 10],
  // https://aistudio.google.com/docs/pricing, checked 2026-12-26. No long-context tier.
  // Google reports no cache writes, so the write rate is the input rate.
  'gemini-helium': [1.5, 0.075, 1.5, 7.5],
  'gemini-4-neon': [3, 0.15, 3, 15],
  'gemini-4-carbon': [4, 0.2, 4, 20],
};

export function modelPrice(
  model: string | undefined,
  input: number | undefined,
  output: number | undefined,
  cacheRead = 0,
  cacheWrite = 0,
): { usd: number; estimated: true } | undefined {
  const rate = rates[model?.replace(/-\d{4}-\d{2}-\d{2}$/, '') ?? ''];
  if (!rate || input === undefined || output === undefined) return;
  if (![input, output, cacheRead, cacheWrite].every((n) => Number.isFinite(n) && n >= 0)) return;
  if (cacheRead + cacheWrite > input) return;
  const long = input > 272_000 && !model!.startsWith('gemini-');
  const uncached = input - cacheRead - cacheWrite;
  const usd =
    ((uncached * rate[0] + cacheRead * rate[1] + cacheWrite * rate[2]) * (long ? 2 : 1) +
      output * rate[3] * (long ? 1.5 : 1)) /
    1_000_000;
  return { usd, estimated: true };
}
