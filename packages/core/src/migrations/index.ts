import { migration1 } from './001';
import { migration2 } from './002';

export interface Migration {
  readonly version: number;
  readonly sql: string;
}

// Published steps are immutable. Append the next numbered module here.
export const migrations: readonly Migration[] = [migration1, migration2];
