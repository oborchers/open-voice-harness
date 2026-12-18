import { value } from './private';
import type { Session } from '../contracts';
import { version } from '../generated/example';
import { migrations } from '../migrations';
import { encode } from '../json';
export const allowed = encode({ value, version, migrations });
export type Allowed = Session;
