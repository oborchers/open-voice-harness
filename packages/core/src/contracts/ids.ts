import { InputError } from './input-error';
import type { IdTypes } from './id-kinds';
import { idPatterns } from './id-kinds';
export type { IdTypes } from './id-kinds';

export function parseId<K extends keyof IdTypes>(prefix: K, input: string): IdTypes[K] {
  if (!idPatterns[prefix].test(input)) throw new InputError(`Invalid ${prefix} ID`);
  return input as IdTypes[K];
}

/** Match only a stored upload address in the conversation that owns the reference. */
export function localAttachmentId(
  reference: string,
  conversation: string,
): IdTypes['upl'] | undefined {
  const prefix = `/v1/conversations/${conversation}/attachments/`;
  if (!reference.startsWith(prefix)) return;
  const suffix = reference.slice(prefix.length);
  if (idPatterns.upl.test(suffix)) return parseId('upl', suffix);
}
