import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { InboxRow } from './inbox-row';
import { needsEntryLabel, originPrecision } from './inbox-time';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxKind, InboxPage, InboxReadFilter } from '@ovh/core/contracts';

/** Read the first page and as many following pages as are currently shown. */
async function readPages(
  access: InboxAccess,
  { kind, readState }: Section,
  count: number,
  signal: AbortSignal,
) {
  let next = await access.list(kind, readState, undefined, signal);
  let loaded = 1;
  for (; loaded < count && next.nextCursor; loaded++) {
    if (signal.aborted) break;
    const tail = await access.list(kind, readState, next.nextCursor, signal);
    next = { ...tail, items: [...next.items, ...tail.items] };
  }
  return { next, loaded };
}

/** One filtered view: the server lists only entries on this side of the read preference. */
export interface Section {
  kind: InboxKind;
  readState: InboxReadFilter;
  empty: string;
}

function useFeed(access: InboxAccess, section: Section, revision: string) {
  const { kind, readState } = section;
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
  }, [access, kind, readState, revision]);

  async function refresh(signal: AbortSignal) {
    setState('loading');
    setFailure(undefined);
    try {
      const { next, loaded } = await readPages(access, section, pages.current, signal);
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

  async function readPage(source: InboxAccess, signal: AbortSignal, cursor?: string) {
    setState('loading');
    setFailure(undefined);
    try {
      const next = await source.list(kind, readState, cursor, signal);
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
      else void readPage(access, signal, page?.nextCursor);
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

function useCollapseMissing(
  items: InboxItem[],
  state: string,
  expanded: string | undefined,
  collapse: (id: undefined) => void,
) {
  useEffect(() => {
    if (state === 'ready' && expanded && !items.some((item) => item.id === expanded))
      collapse(undefined);
  }, [items, state, expanded, collapse]);
}

function focusRow(list: HTMLUListElement | null, index: number, fallback: HTMLElement | null) {
  const row = list?.children.item(index)?.querySelector('button');
  (row ?? fallback)?.focus();
}

type Focus = { index: number; from: HTMLElement; immediate?: true };

/**
 * The entry the reader has open. An entry the reader moved to the other view by marking it stays
 * open, outside the page, until the reader folds it or opens another one. A refresh that lists it
 * again takes it back.
 */
function useOpenEntry(
  feed: ReturnType<typeof useFeed>,
  section: Section,
  nextFocus: React.RefObject<Focus | undefined>,
) {
  const [expanded, setExpanded] = useState<string>();
  const [pinned, setPinned] = useState<{
    item: InboxItem;
    index: number;
    read: InboxItem['readState'];
  }>();
  const pinnedShown = pinned && !feed.items.some((item) => item.id === pinned.item.id);
  const shown = pinnedShown
    ? [...feed.items.slice(0, pinned.index), pinned.item, ...feed.items.slice(pinned.index)]
    : feed.items;
  useCollapseMissing(shown, feed.state, expanded, setExpanded);
  return {
    expanded,
    shown,
    readOf: (item: InboxItem) =>
      pinnedShown && pinned.item.id === item.id ? pinned.read : feed.confirmedRead(item),
    toggle: (id: string, from: HTMLElement) => {
      const open = expanded === id;
      if (pinned) {
        // Folding the moved entry takes it out of the list; keep the focus in the list.
        if (open && pinnedShown) {
          const index = shown.findIndex((item) => item.id === id);
          nextFocus.current = { index: Math.min(index, shown.length - 2), from, immediate: true };
        }
        setPinned(undefined);
      }
      setExpanded(open ? undefined : id);
    },
    confirm: (saved: InboxItem) => {
      feed.confirm(saved);
      const side = saved.readState === 'unread' ? 'unread' : 'read';
      const at = shown.findIndex((item) => item.id === saved.id);
      if (at < 0 || expanded !== saved.id || (side === section.readState && !pinned)) return;
      if (side !== section.readState) feed.remove(saved.id);
      const same = pinned?.item.id === saved.id;
      setPinned({
        item: same ? pinned.item : shown[at]!,
        index: same ? pinned.index : at,
        read: saved.readState,
      });
    },
    drop: (id: string) => {
      setPinned((prior) => (prior?.item.id === id ? undefined : prior));
      setExpanded((prior) => (prior === id ? undefined : prior));
    },
  };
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
  section: Section;
  openOrigin: (item: InboxItem) => void;
  callConversation: string | undefined;
  revision: string;
  changed: () => void;
}) {
  const feed = useFeed(access, section, revision);
  const nextFocus = useRef<Focus>(undefined);
  const open = useOpenEntry(feed, section, nextFocus);
  const { shown } = open;
  const [notice, setNotice] = useState('');
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const next = nextFocus.current;
    if (!next || (feed.state !== 'ready' && !next.immediate)) return;
    nextFocus.current = undefined;
    const { activeElement, body } = next.from.ownerDocument;
    if (activeElement === next.from || (!next.from.isConnected && activeElement === body))
      focusRow(list.current, next.index, more.current ?? list.current);
  }, [shown.length, feed.items, feed.state]);

  const hide = (id: string, from: HTMLElement) => {
    const index = shown.findIndex((item) => item.id === id);
    nextFocus.current = { index: Math.min(index, shown.length - 2), from };
    open.drop(id);
    feed.remove(id);
    setNotice('Notice removed from the inbox.');
    changed();
  };

  return (
    <>
      <FeedStatus feed={feed} shown={shown.length} empty={section.empty} notice={notice} />
      <ul ref={list} tabIndex={-1} aria-label="Inbox items">
        {shown.map((item) => (
          <InboxRow
            key={item.id}
            item={item}
            view={section.readState}
            showEntry={needsEntryLabel(item, shown)}
            precision={originPrecision(item, shown)}
            inCall={item.origin.conversationId === callConversation}
            access={access}
            changed={changed}
            confirmed={open.confirm}
            confirmedRead={open.readOf(item)}
            expanded={open.expanded === item.id}
            toggle={(from) => open.toggle(item.id, from)}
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
  shown,
  empty,
  notice,
}: {
  feed: ReturnType<typeof useFeed>;
  shown: number;
  empty: string;
  notice: string;
}) {
  let text = notice;
  if (feed.state === 'loading') text = 'Loading inbox…';
  else if (feed.state === 'ready' && !shown && !feed.more)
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
