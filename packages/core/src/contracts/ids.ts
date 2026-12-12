import { InputError } from './input-error';
import type { IdTypes } from './id-kinds';
import { idPatterns } from './id-kinds';
export type { IdTypes } from './id-kinds';

export function parseId<K extends keyof IdTypes>(prefix: K, input: string): IdTypes[K] {
  if (!idPatterns[prefix].test(input)) throw new InputError(`Invalid ${prefix} ID`);
  return input as IdTypes[K];
}
