import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationSearchHit, InboxItem, TypedMessage } from '@ovh/core/contracts';
import { isRemoval, threadItems } from '../state/thread';
import { transcriptItemId } from '@ovh/core/contracts';
import type { SessionState } from '../state/session';
import { useConversationRoute } from './conversation-route';
import { useFullHistory, useHistory, type History, type HistoryTarget } from './history';
import type { Ports } from './hooks';

/** A deletion elsewhere brings no rows of its own, so the viewed entries are read again. */
function useForgetRemoved(
  removal: SessionState['removedElsewhere'],
  viewed: string | undefined,
  forget: (artifactId: string) => void,
) {
  // Each removal is applied once. Coming to its conversation later reads it anyway.
  const applied = useRef(removal);
  useEffect(() => {
    if (removal === applied.current) return;
    applied.current = removal;
    if (removal && removal.conversationId === viewed) forget(removal.artifactId);
  }, [removal, viewed, forget]);
}

/**
 * The conversation in view and its history window. The window reads once when it opens.
 * The first stream snapshot is not a reason to read again: only a later one is, or a new file.
 */
export function useViewedHistory(
  ports: Ports,
  { conversationId, snapshots, historyReloads, entries, removedElsewhere }: SessionState,
) {
  const { viewed, unreadable, target, show, showing } = useConversationRoute(ports.env.route);
  const whole = useFullHistory(ports, viewed);
  const openTarget = (id: string, from: HistoryTarget['from'], sequence?: number) =>
    // Re-read even if this conversation or entry is already open.
    show(id, 'push', { from, ...(sequence === undefined ? {} : { sequence }) });
  const savedFile = useMemo(
    () =>
      Object.values(entries)
        .reverse()
        .find(
          (entry) =>
            entry.conversationId === viewed &&
            (entry.attachments?.length || entry.toolEvent?.kind === 'agent_result'),
        ),
    [entries, viewed],
  );
  // A conversation other than the selected one has no version to compare, so every new
  // snapshot reads it once more. The selected one reads again only after its version moved.
  const reads = viewed === conversationId ? historyReloads : snapshots;
  const [retries, setRetries] = useState(0);
  const retryHistory = useCallback(() => setRetries((count) => count + 1), []);
  const { history, loadOlder, loadNewer, keepArtifact, forget } = useHistory(
    ports,
    viewed,
    `${Math.max(reads - 1, 0)} ${savedFile?.sequence}`,
    target,
    // A new stream snapshot and the reader's "Try again" both repeat a failed read.
    snapshots + retries,
  );
  useForgetRemoved(removedElsewhere, viewed, forget);
  const latest = useCallback(() => viewed && show(viewed, 'push'), [show, viewed]);
  return {
    viewed,
    view: { show, showing },
    history,
    keepArtifact,
    forget,
    retryHistory,
    edges: { loadOlder, loadNewer, latest },
    target,
    unavailable: unreadable || history?.missing === true,
    signInNeeded: history?.unauthorized === true,
    destination: historyDestination(target, history),
    openResult: (hit: ConversationSearchHit) =>
      openTarget(hit.conversation.id, 'search', hit.sequence),
    openInboxOrigin: ({ origin }: InboxItem) =>
      openTarget(origin.conversationId, 'inbox', origin.sequence),
    openMessage: (sequence: number) => viewed && openTarget(viewed, 'files', sequence),
    files: {
      conversation: viewed,
      checked: whole.entries ?? history?.entries,
      whole: whole.entries,
      stale: whole.failed || (history?.failed ?? false),
      refresh: whole.refresh,
    },
  };
}

function historyDestination(target: HistoryTarget | undefined, history: History | undefined) {
  if (!target || !history) return;
  const entry = history.entries.find(({ sequence }) => sequence === target.sequence);
  const missing = history.missing || (!history.failed && target.sequence !== undefined && !entry);
  return {
    target,
    itemId: entry ? transcriptItemId(entry) : undefined,
    unavailable: missing,
  };
}

type Location = Pick<ReturnType<typeof useViewedHistory>, 'files' | 'edges'>;

/** What the thread and the file list show: the window, and the whole transcript once it was read. */
/** Only the selected conversation reports its requests. */
function useOpenQuestions({ conversationId, requests }: SessionState, viewed: string | undefined) {
  return useMemo(() => {
    if (!viewed || viewed !== conversationId) return undefined;
    const open = Object.values(requests).filter(({ state }) => state === 'open');
    return new Set<string>(open.map(({ id }) => id));
  }, [conversationId, requests, viewed]);
}

export function useWindowView(
  history: History | undefined,
  location: Location,
  session: SessionState,
  viewed: string | undefined,
  typed: Record<string, TypedMessage>,
) {
  // Entries from the stream join the window only at its end. Elsewhere they would look adjacent.
  const live = useMemo(() => liveEntries(history, session.entries), [history, session.entries]);
  const items = useMemo(
    () => (viewed ? threadItems(history?.entries ?? [], live, viewed, typed) : []),
    [viewed, history, live, typed],
  );
  const { whole } = location.files;
  const fileItems = useMemo(
    () => (viewed && whole ? threadItems(whole, session.entries, viewed, typed) : items),
    [viewed, whole, session.entries, typed, items],
  );
  return {
    items,
    openQuestions: useOpenQuestions(session, viewed),
    files: { ...location.files, items: fileItems },
    // Which ends of the window have more, and what the read of them is doing.
    edges: {
      ...location.edges,
      older: history?.older !== undefined,
      newer: history?.newer !== undefined,
      ...(history?.loading ? { loading: history.loading } : {}),
      ...(history?.moreFailed ? { failed: history.moreFailed } : {}),
    },
  };
}
/**
 * The stream's entries that belong to the window: at its end everything from its start on.
 * One that removes content also replaces its copy anywhere in the window, older pages included.
 */
export function liveEntries(history: History | undefined, entries: SessionState['entries']) {
  const start = history?.entries[0]?.sequence;
  const away = history?.newer !== undefined;
  if (!away && start === undefined) return entries;
  const held = new Set(history?.entries.map(({ sequence }) => sequence));
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([, entry]) =>
        // Entries from before the window would sit next to it with a gap between.
        (!away && entry.sequence >= start!) || (isRemoval(entry) && held.has(entry.sequence)),
    ),
  );
}
