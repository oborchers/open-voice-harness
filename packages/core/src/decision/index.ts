import type { FolderEvent } from '../contracts';

export { Decisions, type EntryQuery } from './decisions';
export {
  DecisionMissing,
  DecisionRefused,
  type Author,
  type DecisionPorts,
  type Reader,
} from './base';

/** The folder events that this domain announces. */
export const decisionEvents = [
  'decision.changed',
  'senders.changed',
] as const satisfies readonly FolderEvent['type'][];
