import { migration1 } from './001';
import { migration2 } from './002';
import { migration3 } from './003';
import { migration4 } from './004';
import { migration5 } from './005';
import { migration6 } from './006';
import { migration7 } from './007';
import { migration8 } from './008';
import { migration9 } from './009';
import { migration10 } from './010';
import { migration11 } from './011';
import { migration12 } from './012';
import { migration13 } from './013';
import { migration14 } from './014';
import { migration15 } from './015';
import { migration16 } from './016';
import { migration17 } from './017';
import { migration18 } from './018';
import { migration19 } from './019';
import { migration20 } from './020';
import { migration21 } from './021';
import type { DatabasePort } from '../contracts';

export interface Migration {
  readonly version: number;
  readonly sql: string;
  readonly data?: (db: DatabasePort) => void;
}

// Published steps are immutable. Append the next numbered module here.
export const migrations: readonly Migration[] = [
  migration1,
  migration2,
  migration3,
  migration4,
  migration5,
  migration6,
  migration7,
  migration8,
  migration9,
  migration10,
  migration11,
  migration12,
  migration13,
  migration14,
  migration15,
  migration16,
  migration17,
  migration18,
  migration19,
  migration20,
  migration21,
];
