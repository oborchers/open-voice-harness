import type { SessionId } from './contracts';
import type { ModelInboxReadPort } from './inbox-ports';

/** Record just the revisions provided to the model, preserving explicit preferences. */
export function markInboxRead(
  store: ModelInboxReadPort,
  session: SessionId,
  entries: readonly { id: string; revision: number }[],
): void {
  if (!entries.length) return;
  store.transaction(() => {
    const { preferences } = store.conversations.inbox;
    let changed = false;
    for (const { id, revision } of entries) changed = preferences.markRead(id, revision) || changed;
    if (changed) store.recordEvent(session, 'inbox.changed', {});
  });
}
