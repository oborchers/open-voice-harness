import type { IdTypes } from './id-kinds';
import { idPatterns } from './id-kinds';
export type { IdTypes } from './id-kinds';

export function parseId<K extends keyof IdTypes>(prefix: K, input: string): IdTypes[K] {
  if (!idPatterns[prefix].test(input)) throw new Error(`Invalid ${prefix} ID`);
  return input as IdTypes[K];
}
