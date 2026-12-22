import { acceptRetrievedMessages } from '../message';
import type { SessionId } from '../contracts';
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
