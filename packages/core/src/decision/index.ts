import type { FolderEvent } from '../contracts';

/** The folder events that this domain announces. */
export const decisionEvents = [
  'decision.changed',
  'senders.changed',
] as const satisfies readonly FolderEvent['type'][];
