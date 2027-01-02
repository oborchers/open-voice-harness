import type { FolderEvent } from '../contracts';

export { Decisions } from './decisions';
export type { Orderer, OrderedThing, OrderRequest } from './orders';
export { stable } from './rules';
export { DecisionMissing, DecisionRefused, type Author, type Reader } from './base';
export { refOf, type DecisionRow } from './records';

/** The folder events that this domain announces. */
export const decisionEvents = [
  'decision.changed',
  'senders.changed',
] as const satisfies readonly FolderEvent['type'][];
