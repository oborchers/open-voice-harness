import { LiveConnectionRejected, contextBridgeRatio } from '@ovh/core/contracts';
import type { LiveTool, ResolvedLive } from '@ovh/core/contracts';
import { gptConnectionOptions } from './adapter-settings';
import { countAppendTokens, preloadTokenizer } from './gpt-injection';
import { geminiDeclarations } from './gemini-tools';

export const gptInstructionLimit = 16384;
export const gptStartupInstructionBudget = Math.floor(gptInstructionLimit * 0.95);
export const gemini4LiveContext = 131072;

/** Offline estimate using the OpenAI o200k_base tokenizer. Gemini does not
 * offer an offline count for Live, so use the same estimate with headroom. */
export function liveInstructionSize(adapter: string, value: string): number {
  preloadTokenizer();
  const tokens = countAppendTokens(value);
  return adapter === 'gemini-live' ? Math.ceil(tokens * 1.05) : tokens;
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

export function liveTurnInstruction(adapter: string) {
  if (adapter === 'gpt-live')
    return {
      key: 'gpt_live_turn_instructions',
      defaultText:
        'Wait until the caller has finished speaking before you answer. Stay silent during short pauses if their thought or sentence is still unfinished. Do not speak over the caller or give listening cues such as "mhm" or "all right" while they speak. If the caller starts speaking during your answer, stop and listen until they finish.',
    };
}

export function liveInstructionMeasurement(adapter: string) {
  return {
    size: (value: string) => liveInstructionSize(adapter, value),
    unit: 'estimated tokens',
    canAppend: adapter === 'gpt-live',
    includesHistoryBoundary: adapter === 'gemini-live',
  };
}

export function startupInstructionBudget(
  adapter: string,
  limit: number,
  tools: readonly LiveTool[],
  ratio?: number,
): number {
  if (adapter !== 'gemini-live') return limit;
  const declarations = geminiDeclarations(tools);
  const toolTokens = declarations.length
    ? liveInstructionSize(adapter, JSON.stringify([{ functionDeclarations: declarations }]))
    : 0;
  return Math.max(0, Math.floor(limit * contextBridgeRatio(ratio)) - toolTokens);
}

export function assertLiveInstructionLimit(adapter: string, value: string, limit: number): void {
  const { size, unit } = liveInstructionMeasurement(adapter);
  const measured = size(value);
  if (measured > limit)
    throw new LiveConnectionRejected(
      `Live instructions use ${measured} ${unit} (startup token budget ${limit}).`,
    );
}
