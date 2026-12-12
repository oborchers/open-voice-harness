import type { ExternalEnvelope } from '@ovh/core/contracts';
import type * as Tokenizer from 'gpt-tokenizer/encoding/o200k_base';
import { quoted } from './protocol';

export const gptAppendTokens = 400;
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

export function splitForAppend(
  text: string,
  serialize: (text: string, part: number) => string,
): string[] {
  const whole = serialize(text, 0);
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
    add(start, middle, serialize(characters.slice(start, middle).join(''), payloads.length));
    add(middle, end, serialize(characters.slice(middle, end).join(''), payloads.length));
  }
  add(0, characters.length, whole);
  return payloads;
}

export function appendContent(input: ExternalEnvelope | string, text: string): string {
  return typeof input === 'string' ? text : quoted({ ...input, text });
}
