/**
 * The offline token count that GPT-Live appends and the instruction budgets of both providers use.
 */
import type * as Tokenizer from 'gpt-tokenizer/encoding/o200k_base';

let tokenizer: typeof Tokenizer | undefined;

export function preloadTokenizer(): void {
  // Load the vocabulary before opening a provider connection.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  tokenizer ??= require('gpt-tokenizer/encoding/o200k_base') as typeof Tokenizer;
}

function encoding() {
  if (!tokenizer) throw new Error('GPT append tokenizer has not been preloaded');
  return tokenizer;
}

const encodingOptions = { disallowedSpecial: new Set<string>() };

export function withinTokenLimit(payload: string, limit: number): boolean {
  return encoding().isWithinTokenLimit(payload, limit, encodingOptions) !== false;
}

export function countAppendTokens(payload: string): number {
  return encoding().countTokens(payload, encodingOptions);
}
