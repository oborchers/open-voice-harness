import { migration21 } from './021';
import { migration22 } from './022';
import { migration23 } from './023';
import { migration24 } from './024';
import type { DatabasePort } from '../contracts';

export interface Migration {
  readonly version: number;
  readonly sql: string;
  readonly data?: (db: DatabasePort) => void;
}

// The first step creates the whole schema at its version. Published steps are immutable.
// Append the next numbered module here, one version above the last.
export const migrations: readonly Migration[] = [
  migration21,
  migration22,
  migration23,
  migration24,
];
