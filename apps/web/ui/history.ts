import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type {
  Artifact,
  Conversation,
  ConversationView,
  TranscriptEntry,
} from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { HistoryRead } from '../platform/history-read';
import { runOf, withLatest, withNewer, withOlder, type HistoryRun } from '../state/history-window';
import type { Ports } from './hooks';

export type HistoryTarget = { sequence?: number; from: 'search' | 'inbox' | 'files' };

export interface History extends HistoryRun {
  id: string;
  conversation?: Conversation;
  /** The open text as of the last read of the newest entries. */
  artifact?: Artifact | undefined;
  failed: boolean;
  missing?: boolean;
  /** The session ended, so nothing can be said about this conversation yet. */
  unauthorized?: boolean;
  target: HistoryTarget | undefined;
  /** The one running read of older or newer entries. */
  loading?: 'older' | 'newer' | undefined;
  /** The last read of older or newer entries failed. */
  moreFailed?: 'older' | 'newer' | undefined;
}

const opening = (target: HistoryTarget | undefined): HistoryRead =>
  target?.sequence === undefined ? { latest: true } : { around: target.sequence };

function failure(id: string, target: HistoryTarget | undefined, error: unknown) {
  const status = error instanceof ApiError ? error.status : undefined;
  // Unknown and not allowed look alike, and neither keeps content that was shown before.
  const missing = status === 404 || status === 403;
  return (shown: History | undefined): History => ({
    ...(shown?.id === id && !missing ? shown : { entries: [], older: undefined, newer: undefined }),
    id,
    target,
    failed: true,
    missing,
    unauthorized: status === 401,
  });
}

/** What a read of a window says about the conversation itself. */
const facts = ({ conversation, artifact }: ConversationView) => ({
  conversation,
  artifact,
  failed: false,
});

type Done = (view: ConversationView) => void;

/** Waits until the view may change, such as until scrolling has ended. */
export type Hold = () => Promise<void>;

/** The one read this conversation may have running. A newer read drops an older one. */
function useReader({ api }: Pick<Ports, 'api'>, id: string | undefined) {
  const running = useRef<AbortController>(undefined);
  const read = useCallback(
    (request: HistoryRead, done: Done, failed: (error: unknown) => void, hold?: Hold) => {
      running.current?.abort();
      const controller = new AbortController();
      running.current = controller;
      const settle =
        <T>(next: (value: T) => void) =>
        (value: T) => {
          if (controller.signal.aborted) return;
          running.current = undefined;
          next(value);
        };
      const answer = api.window(id!, request, controller.signal);
      // The read stays the running one while its answer is held back.
      const shown = hold ? answer.then((view) => hold().then(() => view)) : answer;
      shown.then(settle(done), settle(failed));
    },
    [api, id],
  );
  const stop = useCallback(() => {
    running.current?.abort();
    running.current = undefined;
  }, []);
  return { read, stop, busy: () => running.current !== undefined };
}

/** A read of older or newer entries, one at a time, that grows the window it started from. */
function useMore(
  id: string | undefined,
  latest: RefObject<History | undefined>,
  { read, busy }: Pick<ReturnType<typeof useReader>, 'read' | 'busy'>,
  setHistory: Dispatch<SetStateAction<History | undefined>>,
) {
  return useCallback(
    (side: 'older' | 'newer', hold?: Hold) => {
      const shown = latest.current;
      const cursor = shown?.[side];
      if (!id || !shown || shown.id !== id || cursor === undefined || busy()) return;
      const update = (change: (now: History) => History) =>
        setHistory((now) => (now?.id === id && now.target === shown.target ? change(now) : now));
      update((now) => ({ ...now, loading: side, moreFailed: undefined }));
      read(
        side === 'older' ? { before: cursor } : { after: cursor },
        (view) =>
          update((now) => ({
            ...now,
            ...(side === 'older' ? withOlder(now, view) : withNewer(now, view)),
            loading: undefined,
          })),
        () => update((now) => ({ ...now, loading: undefined, moreFailed: side })),
        hold,
      );
    },
    [id, latest, read, busy, setHistory],
  );
}

/** Stores the answer to opening or closing a text in the conversation in view. */
function useKeepArtifact(
  id: string | undefined,
  setHistory: Dispatch<SetStateAction<History | undefined>>,
) {
  return useCallback(
    (artifact: Artifact) =>
      setHistory((now) => (now && now.id === id ? { ...now, artifact } : now)),
    [id, setHistory],
  );
}

/** The window with its entries as they are stored now, and without the deleted open text. */
function withoutText(now: History, stored: TranscriptEntry[], artifactId: string): History {
  const rows = new Map(stored.map((entry) => [entry.sequence, entry]));
  return {
    ...now,
    artifact: now.artifact?.id === artifactId ? undefined : now.artifact,
    entries: now.entries.map((entry) => rows.get(entry.sequence) ?? entry),
  };
}

/**
 * Replaces the loaded entries after a text was deleted without its rows arriving. The window
 * keeps its range, so the reader keeps their place. Without one, the opening read starts over.
 */
function useForgetText(
  { api }: Pick<Ports, 'api'>,
  id: string | undefined,
  latest: RefObject<History | undefined>,
  setHistory: Dispatch<SetStateAction<History | undefined>>,
  reload: () => void,
) {
  return useCallback(
    (artifactId: string) => {
      if (!id || latest.current?.id !== id) return reload();
      api
        .view(id, { includeAttachmentStatus: true })
        .then(
          ({ entries }) =>
            setHistory((now) => (now?.id === id ? withoutText(now, entries, artifactId) : now)),
          reload,
        );
    },
    [api, id, latest, setHistory, reload],
  );
}

/**
 * The window of one conversation's transcript that is in view. It opens on the newest entries,
 * or around a target, and grows by one read at a time. A new revision reads the newest entries
 * again, except at the first one, which the opening read already covers.
 */
export function useHistory(
  ports: Ports,
  id: string | undefined,
  revision: string,
  target: HistoryTarget | undefined,
  /** Counts stream snapshots. A failed read is tried again at the next one. */
  retry = 0,
) {
  const [history, setHistory] = useState<History>();
  const latest = useRef(history);
  latest.current = history;
  const [attempt, setAttempt] = useState(0);
  const reader = useReader(ports, id);
  const { read, stop } = reader;
  const opened = useRef<string>(undefined);
  const revisionNow = useRef(revision);
  revisionNow.current = revision;
  const targetNow = useRef(target);
  targetNow.current = target;
  useEffect(() => {
    if (latest.current?.failed) setAttempt((count) => count + 1);
  }, [retry]);
  useEffect(() => {
    opened.current = revisionNow.current;
    if (!id) return;
    read(
      opening(target),
      (view) => setHistory({ id, target, ...runOf(view), ...facts(view) }),
      (error) => setHistory(failure(id, target, error)),
    );
    return stop;
  }, [id, target, attempt, read, stop]);
  useEffect(() => {
    if (!id || opened.current === revision) return;
    opened.current = revision;
    const shown = latest.current;
    // The opening read has not answered yet, so it starts again on the newer version.
    if (!shown || shown.id !== id || shown.target !== targetNow.current) {
      setAttempt((count) => count + 1);
      return;
    }
    // A window away from the end changes only at its own entries; the live stream covers the end.
    if (shown.failed || shown.newer !== undefined) return;
    const same = (now: History | undefined) =>
      now?.id === id && now.target === shown.target ? now : undefined;
    read(
      { latest: true },
      (view) =>
        setHistory((now) => {
          const current = same(now);
          return current
            ? {
                ...current,
                ...withLatest(current, view),
                ...facts(view),
                loading: undefined,
              }
            : now;
        }),
      (error) =>
        setHistory((now) => {
          const current = same(now);
          return current
            ? { ...failure(id, shown.target, error)(current), loading: undefined }
            : now;
        }),
    );
  }, [id, revision, read]);
  const more = useMore(id, latest, reader, setHistory);
  const keepArtifact = useKeepArtifact(id, setHistory);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  const forget = useForgetText(ports, id, latest, setHistory, reload);
  return {
    forget,
    history: history && history.id === id && history.target === target ? history : undefined,
    loadOlder: useCallback((hold?: Hold) => more('older', hold), [more]),
    loadNewer: useCallback(() => more('newer'), [more]),
    keepArtifact,
  };
}

/** The whole transcript, read only when something asks for it, such as the file list. */
export function useFullHistory({ api }: Ports, id: string | undefined) {
  const [asked, setAsked] = useState<{ id: string; times: number }>();
  const [read, setRead] = useState<{ id: string; entries?: TranscriptEntry[]; failed: boolean }>();
  useEffect(() => {
    if (!id || asked?.id !== id) return;
    let current = true;
    api.view(id, { includeAttachmentStatus: true }).then(
      (view) => current && setRead({ id, entries: view.entries, failed: false }),
      () =>
        current &&
        setRead((shown) => ({
          id,
          ...(shown?.id === id ? { entries: shown.entries } : {}),
          failed: true,
        })),
    );
    return () => {
      current = false;
    };
  }, [api, id, asked]);
  const refresh = useCallback(
    () => id && setAsked((now) => ({ id, times: now?.id === id ? now.times + 1 : 1 })),
    [id],
  );
  const shown = read?.id === id ? read : undefined;
  return { entries: shown?.entries, failed: shown?.failed ?? false, refresh };
}
