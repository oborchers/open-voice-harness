import { acceptRetrievedMessages } from '../message';
import type { Artifact, SessionId } from '../contracts';
import type { ModelInboxReadPort } from './ports';

/** Record just the revisions provided to the model, keeping newer revisions intact. */
export function markInboxRead(
  store: ModelInboxReadPort,
  session: SessionId,
  entries: readonly { id: string; revision: number; keepChoice?: boolean }[],
): void {
  if (!entries.length) return;
  store.transaction(() => {
    const { preferences } = store.inbox;
    let changed = false;
    for (const { id, revision, keepChoice } of entries)
      changed = preferences.markRead(id, revision, keepChoice) || changed;
    if (changed) store.recordEvent(session, 'inbox.changed', {});
  });
}

/**
 * What a model has once it got the wording of this version: the last one another sender wrote.
 * A text that no other sender wrote has nothing to mark.
 */
export function artifactRead({ id, data }: Artifact) {
  return data.received ? [{ id, revision: data.received.revision }] : [];
}

/** Commit source acceptance and the matching read revisions before observers receive events. */
export function markRetrievedInboxRead(
  store: ModelInboxReadPort & Parameters<typeof acceptRetrievedMessages>[0],
  session: SessionId,
  entries: readonly { id: string; revision: number }[],
  time: string,
): void {
  store.transaction(() => {
    acceptRetrievedMessages(
      store,
      entries.map(({ id }) => id),
      time,
    );
    markInboxRead(store, session, entries);
  });
}
