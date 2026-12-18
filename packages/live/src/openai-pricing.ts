/** Standard rates checked 2026-12-18:
 * https://developers.openai.com/api/docs/models/gpt-6-luna
 * USD per million tokens: input 0.10, cache read 0.01, cache write 0.125, output 0.50.
 * Above 272K input tokens: input/cache x2, output x1.5 for the entire request.
 */
export function lunaPrice(
  model: string | undefined,
  input: number | undefined,
  output: number | undefined,
  cacheRead = 0,
  cacheWrite = 0,
): { usd: number; estimated: true } | undefined {
  if (model !== 'gpt-6-luna' || input === undefined || output === undefined) return;
  if (![input, output, cacheRead, cacheWrite].every((n) => Number.isFinite(n) && n >= 0)) return;
  if (cacheRead + cacheWrite > input) return;
  const long = input > 272_000;
  const uncached = input - cacheRead - cacheWrite;
  const usd =
    ((uncached * 0.1 + cacheRead * 0.01 + cacheWrite * 0.125) * (long ? 2 : 1) +
      output * 0.5 * (long ? 1.5 : 1)) /
    1_000_000;
  return { usd, estimated: true };
}
