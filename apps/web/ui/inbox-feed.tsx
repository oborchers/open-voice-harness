import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { sideOf, useForgetEntry, useInboxList } from './inbox-queries';
import { InboxRow } from './inbox-row';
import { needsEntryLabel, originPrecision } from './inbox-time';
import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxKind, InboxReadFilter } from '@ovh/core/contracts';

/** One filtered view: the server lists only entries on this side of the read preference. */
export interface Section {
  kind: InboxKind;
  readState: InboxReadFilter;
  empty: string;
}

function useFeed(access: InboxAccess, { kind, readState }: Section) {
  const { query, items } = useInboxList(access, kind, readState);
  // Refreshing the shown pages and reading an older page fail and retry separately.
  const loading = query.isFetching;
  const failure = query.isFetchNextPageError ? ('more' as const) : ('refresh' as const);
  const state = loading ? 'loading' : query.isError ? 'failed' : 'ready';
  return {
    items,
    more: query.hasNextPage,
    state,
    failure,
    load: () => {
      if (loading) return;
      if (state === 'failed' && failure === 'refresh') void query.refetch();
      else void query.fetchNextPage();
    },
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
 * open until the reader folds it or opens another one, also when a refresh no longer lists it.
 */
function useOpenEntry(
  feed: ReturnType<typeof useFeed>,
  view: InboxReadFilter,
  nextFocus: React.RefObject<Focus | undefined>,
) {
  const [expanded, setExpanded] = useState<string>();
  const [moved, setMoved] = useState<{ item: InboxItem; index: number; open: boolean }>();
  const unlisted = moved?.open && !feed.items.some((item) => item.id === moved.item.id);
  const listed = unlisted
    ? [...feed.items.slice(0, moved.index), moved.item, ...feed.items.slice(moved.index)]
    : feed.items;
  // A folded entry the reader moved leaves at once, before the refresh confirms it.
  const left = (item: InboxItem) =>
    item.id === moved?.item.id && item.id !== expanded && sideOf(item) !== view;
  const shown = listed.filter((item) => !left(item));
  useCollapseMissing(shown, feed.state, expanded, setExpanded);
  return {
    expanded,
    shown,
    toggle: (id: string, from: HTMLElement) => {
      const index = shown.findIndex((item) => item.id === id);
      const open = expanded === id;
      // Folding a moved entry takes it out of the list; keep the focus in the list.
      if (open && moved?.open && (unlisted || sideOf(shown[index]!) !== view))
        nextFocus.current = { index: Math.min(index, shown.length - 2), from, immediate: true };
      setMoved((prior) => prior && { ...prior, open: false });
      setExpanded(open ? undefined : id);
    },
    marked: (saved: InboxItem) => {
      const index = shown.findIndex((item) => item.id === saved.id);
      if (index < 0 || expanded !== saved.id) return;
      const known = moved?.open && moved.item.id === saved.id;
      if (known || sideOf(saved) !== view)
        setMoved({ item: saved, index: known ? moved.index : index, open: true });
    },
    drop: (id: string) => {
      setMoved((prior) => (prior?.item.id === id ? undefined : prior));
      setExpanded((prior) => (prior === id ? undefined : prior));
    },
  };
}

export function InboxFeed({
  access,
  section,
  openOrigin,
  callConversation,
}: {
  access: InboxAccess;
  section: Section;
  openOrigin: (item: InboxItem) => void;
  callConversation: string | undefined;
}) {
  const feed = useFeed(access, section);
  const forget = useForgetEntry();
  const nextFocus = useRef<Focus>(undefined);
  const open = useOpenEntry(feed, section.readState, nextFocus);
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
    forget(id);
    setNotice('Notice removed from the inbox.');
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
            marked={open.marked}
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
