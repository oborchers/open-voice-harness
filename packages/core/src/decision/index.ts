import type { FolderEvent } from '../contracts';

export { Decisions } from './decisions';
export { DecisionMissing, DecisionRefused, type Author, type Reader } from './base';

/** The folder events that this domain announces. */
export const decisionEvents = [
  'decision.changed',
  'senders.changed',
] as const satisfies readonly FolderEvent['type'][];
