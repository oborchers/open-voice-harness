import { LiveConnectionRejected } from '@ovh/core/contracts';
import type { ResolvedLive } from '@ovh/core/contracts';
import { gptConnectionOptions } from './adapter-settings';
import { countAppendTokens, preloadTokenizer } from './gpt-injection';

export const gptInstructionLimit = 16384;
export const gemini4LiveContext = 131072;

/** GPT-Live uses the local OpenAI tokenizer. For Gemini use UTF-8 bytes as a
 * conservative estimate, since Google does not ship a tokenizer for Live. */
export function liveInstructionSize(adapter: string, value: string): number {
  if (adapter === 'gpt-live') {
    preloadTokenizer();
    return countAppendTokens(value);
  }
  return new TextEncoder().encode(value).length;
}

export function geminiInstructionLimit(model: string | undefined): number | undefined {
  return model === 'gemini-4-live' ? gemini4LiveContext : undefined;
}

export function liveCanReadInstructions(
  adapter: string,
  resolved: ResolvedLive,
  reader: string,
): boolean {
  if (!resolved.offerTools) return false;
  if (adapter !== 'gpt-live') return true;
  const { delegation, provider } = gptConnectionOptions(resolved.connection.options);
  const choice = provider?.responses?.tool_choice;
  if (delegation === 'client') return true;
  return typeof choice === 'object'
    ? choice.type === 'function' && choice['name'] === reader
    : choice !== 'none';
}

export function liveInstructionMeasurement(adapter: string) {
  return {
    size: (value: string) => liveInstructionSize(adapter, value),
    unit: adapter === 'gpt-live' ? 'estimated tokens' : 'UTF-8 bytes',
    includesHistoryBoundary: adapter === 'gemini-live',
  };
}

export function assertLiveInstructionLimit(adapter: string, value: string, limit: number): void {
  const { size, unit } = liveInstructionMeasurement(adapter);
  const measured = size(value);
  if (measured > limit)
    throw new LiveConnectionRejected(
      `Live instructions use ${measured} ${unit} (startup token budget ${limit}).`,
    );
}
