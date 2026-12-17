import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { InboxRow } from './inbox-row';
import { needsEntryLabel, originPrecision } from './inbox-time';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxKind, InboxPage } from '@ovh/core/contracts';

/** Read the first page and as many following pages as are currently shown. */
async function readPages(access: InboxAccess, kind: InboxKind, count: number, signal: AbortSignal) {
  let next = await access.list(kind, undefined, signal);
  let loaded = 1;
  for (; loaded < count && next.nextCursor; loaded++) {
    if (signal.aborted) break;
    const tail = await access.list(kind, next.nextCursor, signal);
    next = { ...tail, items: [...next.items, ...tail.items] };
  }
  return { next, loaded };
}

function useFeed(access: InboxAccess, kind: InboxKind, revision: string) {
  const [page, setPage] = useState<InboxPage>();
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  // Refreshing the shown pages and reading an older page fail and retry separately.
  const [failure, setFailure] = useState<'refresh' | 'more'>();
  const controller = useRef<AbortController>(undefined);
  const pages = useRef(1);
  // Server-confirmed read states, kept per item and content revision until a refresh reconciles.
  const [confirmed, setConfirmed] = useState<Record<string, InboxItem>>({});
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    void refresh(current.signal);
    return () => current.abort();
  }, [access, kind, revision]);

  async function refresh(signal: AbortSignal) {
    setState('loading');
    setFailure(undefined);
    try {
      const { next, loaded } = await readPages(access, kind, pages.current, signal);
      if (signal.aborted) return;
      pages.current = loaded;
      setPage(next);
      setConfirmed({});
      setState('ready');
    } catch {
      if (signal.aborted) return;
      setFailure('refresh');
      setState('failed');
    }
  }

  async function readPage(
    source: InboxAccess,
    category: InboxKind,
    signal: AbortSignal,
    cursor?: string,
  ) {
    setState('loading');
    setFailure(undefined);
    try {
      const next = await source.list(category, cursor, signal);
      if (signal.aborted) return;
      setPage((prior) =>
        cursor && prior ? { ...next, items: [...prior.items, ...next.items] } : next,
      );
      if (cursor) pages.current++;
      setState('ready');
    } catch {
      if (signal.aborted) return;
      setFailure('more');
      setState('failed');
    }
  }

  return {
    items: page?.items ?? [],
    more: page?.nextCursor !== undefined,
    state,
    failure,
    load: () => {
      const signal = controller.current?.signal;
      if (!signal || state === 'loading') return;
      if (failure === 'refresh') void refresh(signal);
      else void readPage(access, kind, signal, page?.nextCursor);
    },
    /** Adopt a confirmed read state at once; the background refresh reconciles the rest. */
    confirm: (saved: InboxItem) => setConfirmed((prior) => ({ ...prior, [saved.id]: saved })),
    confirmedRead: (item: InboxItem) => {
      const saved = confirmed[item.id];
      return saved && saved.readRevision === item.readRevision ? saved.readState : undefined;
    },
    remove: (id: string) =>
      setPage(
        (prior) => prior && { ...prior, items: prior.items.filter((item) => item.id !== id) },
      ),
  };
}

function useExpanded(items: InboxItem[], state: string) {
  const [expanded, setExpanded] = useState<string>();
  useEffect(() => {
    if (state === 'ready' && expanded && !items.some((item) => item.id === expanded))
      setExpanded(undefined);
  }, [items, state, expanded]);
  return {
    expanded,
    toggle: (id: string) => setExpanded((prior) => (prior === id ? undefined : id)),
  };
}

function focusRow(list: HTMLUListElement | null, index: number, fallback: HTMLElement | null) {
  const row = list?.children.item(index)?.querySelector('button');
  (row ?? fallback)?.focus();
}

export function InboxFeed({
  access,
  section,
  openOrigin,
  callConversation,
  revision,
  changed,
}: {
  access: InboxAccess;
  section: { kind: InboxKind; empty: string };
  openOrigin: (item: InboxItem) => void;
  callConversation: string | undefined;
  revision: string;
  changed: () => void;
}) {
  const feed = useFeed(access, section.kind, revision);
  const { expanded, toggle } = useExpanded(feed.items, feed.state);
  const [notice, setNotice] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const nextFocus = useRef<{ index: number; from: HTMLElement }>(undefined);

  useEffect(() => {
    const next = nextFocus.current;
    if (!next || feed.state !== 'ready') return;
    nextFocus.current = undefined;
    const { activeElement, body } = next.from.ownerDocument;
    if (activeElement === next.from || (!next.from.isConnected && activeElement === body))
      focusRow(list.current, next.index, more.current ?? list.current);
  }, [feed.items, feed.state]);

  const hide = (id: string, from: HTMLElement) => {
    const index = feed.items.findIndex((item) => item.id === id);
    nextFocus.current = { index: Math.min(index, feed.items.length - 2), from };
    feed.remove(id);
    setNotice('Notice removed from the inbox.');
    changed();
  };
  return (
    <>
      <FeedStatus feed={feed} empty={section.empty} notice={notice} />
      <ul ref={list} tabIndex={-1} aria-label="Inbox items">
        {feed.items.map((item) => (
          <InboxRow
            key={item.id}
            item={item}
            precision={originPrecision(item, feed.items)}
            showEntry={needsEntryLabel(item, feed.items)}
            inCall={item.origin.conversationId === callConversation}
            access={access}
            changed={changed}
            confirmed={feed.confirm}
            confirmedRead={feed.confirmedRead(item)}
            expanded={expanded === item.id}
            toggle={() => toggle(item.id)}
            hidden={(from) => hide(item.id, from)}
            openOrigin={openOrigin}
          />
        ))}
      </ul>
      <FeedFooter
        feed={feed}
        more={more}
        retry={(from) => {
          nextFocus.current = { index: feed.items.length, from };
          setNotice('');
          feed.load();
        }}
      />
    </>
  );
}

function FeedStatus({
  feed,
  empty,
  notice,
}: {
  feed: ReturnType<typeof useFeed>;
  empty: string;
  notice: string;
}) {
  let text = notice;
  if (feed.state === 'loading') text = 'Loading inbox…';
  else if (feed.state === 'ready' && !feed.items.length && !feed.more)
    text = notice ? `${notice} ${empty}` : empty;
  return (
    <p role="status" className="py-2 text-sm text-muted empty:hidden">
      {text}
    </p>
  );
}

function FeedFooter({
  feed,
  more,
  retry,
}: {
  feed: ReturnType<typeof useFeed>;
  more: React.Ref<HTMLButtonElement>;
  retry: (from: HTMLElement) => void;
}) {
  return (
    <>
      {feed.state === 'failed' && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {feed.failure === 'more'
            ? 'Could not load more inbox items.'
            : 'Could not load inbox items.'}
        </p>
      )}
      {(feed.more || feed.state === 'failed') && (
        <Button
          ref={more}
          className="mt-3"
          aria-disabled={feed.state === 'loading'}
          onClick={(event) => {
            if (feed.state !== 'loading') retry(event.currentTarget);
          }}
        >
          {feed.state === 'failed' ? 'Try again' : 'Load more'}
        </Button>
      )}
    </>
  );
}
