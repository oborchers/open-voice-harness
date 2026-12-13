import { gptProviderEvents } from './provider-events';
import type { ExternalEnvelope } from '@ovh/core/contracts';
import type * as Tokenizer from 'gpt-tokenizer/encoding/o200k_base';
import { quoted } from './protocol';

// The provider limits the decoded content string, independent of the event frame.

// Source: docs/runtime-contract.md.
export const gptAppendTokens = 500;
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

export function fitsAppend(payload: string): boolean {
  return encoding().isWithinTokenLimit(payload, gptAppendTokens, encodingOptions) !== false;
}

export function countAppendTokens(payload: string): number {
  return encoding().countTokens(payload, encodingOptions);
}

export function splitForAppend(text: string, serialize: (text: string) => string): string[] {
  preloadTokenizer();
  const whole = serialize(text);
  if (fitsAppend(whole)) return [whole];

  const characters = Array.from(text);
  const payloads: string[] = [];
  function add(start: number, end: number, payload: string): void {
    if (fitsAppend(payload)) {
      payloads.push(payload);
      return;
    }
    if (end - start <= 1) throw new Error('Append metadata exceeds token limit');
    const middle = Math.floor((start + end) / 2);
    add(start, middle, serialize(characters.slice(start, middle).join('')));
    add(middle, end, serialize(characters.slice(middle, end).join('')));
  }
  add(0, characters.length, whole);
  return payloads;
}

export function appendContent(input: ExternalEnvelope | string, text: string): string {
  return typeof input === 'string' ? text : quoted({ ...input, text });
}

export function appendTokenCount(parts: readonly string[]): number {
  return parts.reduce((total, part) => total + countAppendTokens(part), 0);
}

export function instructionAppends(parts: string[], eventId: string): string[] {
  return parts.map((content, part) =>
    JSON.stringify({
      type: gptProviderEvents.appendInstructions,
      event_id: part === 0 ? eventId : `${eventId}_${part}`,
      delegation_id: null,
      content,
    }),
  );
}
export const startupInstructionEvent = 'startup_instruction_';
