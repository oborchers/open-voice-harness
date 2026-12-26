import { LiveConnectionRejected, contextBridgeRatio } from '@ovh/core/contracts';
import type { LiveTool, ResolvedLive } from '@ovh/core/contracts';
import { gptConnectionOptions } from './adapter-settings';
import { countAppendTokens, preloadTokenizer } from './gpt-injection';
import { geminiDeclarations } from './gemini-tools';
import { geminiContextLimit, isGeminiModel } from './gemini-models';

export const gptInstructionLimit = 16384;
export const gptStartupInstructionBudget = Math.floor(gptInstructionLimit * 0.95);

/** Offline estimate using the OpenAI o200k_base tokenizer. Gemini does not
 * offer an offline count for Live, so use the same estimate with headroom. */
export function liveInstructionSize(adapter: string, value: string): number {
  preloadTokenizer();
  const tokens = countAppendTokens(value);
  return adapter === 'gemini-live' ? Math.ceil(tokens * 1.05) : tokens;
}

export function geminiInstructionLimit(model: string | undefined): number | undefined {
  return isGeminiModel(model) ? geminiContextLimit : undefined;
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
    unit: 'estimated tokens',
    canAppend: adapter === 'gpt-live',
    includesHistoryBoundary: adapter === 'gemini-live',
    /** False where a delegate holds the tool declarations. */
    declaresToSpeaker: adapter === 'gemini-live',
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
