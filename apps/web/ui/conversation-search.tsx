import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { ConversationSearchHit, ConversationSearchPage } from '@ovh/core/contracts';
import type { Ports } from './hooks';

interface Results {
  query: string;
  busy: boolean;
  failed: boolean;
  page?: ConversationSearchPage;
}

export function useConversationSearch({ api, env }: Ports) {
  const [input, setInput] = useState('');
  const [results, setResults] = useState<Results>();
  const [retry, setRetry] = useState(0);
  const request = useRef<AbortController>(undefined);
  const query = input.trim();
  const current = results?.query === query ? results : undefined;
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    request.current = controller;
    const cancel = env.later(() => {
      api.searchConversations(query, undefined, controller.signal).then(
        (page) => {
          if (!controller.signal.aborted) setResults({ query, busy: false, failed: false, page });
        },
        () => {
          if (!controller.signal.aborted) setResults({ query, busy: false, failed: true });
        },
      );
    }, 200);
    return () => {
      cancel();
      controller.abort();
    };
  }, [api, env, query, retry]);

  function loadMore() {
    const signal = request.current?.signal;
    if (!signal || !current?.page?.nextCursor || current.busy) return;
    const prior = current.page;
    setResults({ ...current, busy: true, failed: false });
    api.searchConversations(query, prior.nextCursor, signal).then(
      (page) => {
        if (!signal.aborted)
          setResults({
            query,
            busy: false,
            failed: false,
            page: { ...page, hits: [...prior.hits, ...page.hits] },
          });
      },
      () => {
        if (!signal.aborted) setResults({ ...current, busy: false, failed: true });
      },
    );
  }
  return {
    input,
    change: (value: string) => {
      if (value.trim() !== query) setResults(undefined);
      setInput(value);
    },
    active: query.length > 0,
    current,
    loadMore,
    retry: () => {
      setResults(undefined);
      setRetry((value) => value + 1);
    },
  };
}

export type ConversationSearch = ReturnType<typeof useConversationSearch>;

export function ConversationSearchField({ search }: { search: ConversationSearch }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div role="search" className="relative mx-1 mt-1 flex items-center">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 size-4 text-muted"
      />
      <input
        ref={inputRef}
        type="search"
        aria-label="Search conversations"
        placeholder="Search conversations"
        maxLength={200}
        value={search.input}
        onChange={(event) => search.change(event.target.value)}
        className="min-h-10 w-full min-w-0 rounded-lg border border-line bg-raise pr-11 pl-9 text-sm placeholder:text-muted pointer-coarse:min-h-11 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden"
      />
      {search.input && (
        <button
          type="button"
          aria-label="Clear search"
          className="absolute right-0 flex size-10 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-ink pointer-coarse:size-11"
          onClick={() => {
            search.change('');
            inputRef.current?.focus();
          }}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  );
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const label = { title: 'Title', voice: 'Speech', typed: 'Typed' };
const resultButton =
  'block min-h-11 w-full cursor-pointer rounded-lg px-3 py-2 text-left text-sm hover:bg-soft focus-visible:bg-soft';

function SearchResult({
  hit,
  open,
}: {
  hit: ConversationSearchHit;
  open: (hit: ConversationSearchHit) => void;
}) {
  const { before, match, after } = hit.snippet;
  const excerpt = (
    <>
      {before}
      <mark className="rounded-sm bg-accent/15 font-semibold text-ink">{match}</mark>
      {after}
    </>
  );
  return (
    <li className="border-b border-line last:border-b-0">
      <button type="button" className={resultButton} onClick={() => open(hit)}>
        <span className="block font-semibold [overflow-wrap:anywhere]">
          {hit.kind === 'title' ? excerpt : hit.conversation.title}
        </span>
        <span className="mt-0.5 block text-xs text-muted">
          {label[hit.kind]} · <time dateTime={hit.time}>{dateTime.format(new Date(hit.time))}</time>
          {hit.conversation.archived && ' · Archived'}
        </span>
        {hit.conversation.conversationFolder && (
          <span className="mt-0.5 block text-xs text-muted [overflow-wrap:anywhere]">
            Folder: {hit.conversation.conversationFolder.name}
          </span>
        )}
        {(hit.preview || hit.kind !== 'title') && (
          <span className="mt-1 block [overflow-wrap:anywhere]">{hit.preview ?? excerpt}</span>
        )}
      </button>
    </li>
  );
}

function searchStatus(current: Results | undefined, count: number): string {
  if (!current || current.busy) return 'Searching…';
  if (current.failed) return '';
  return count ? `${count} results shown.` : 'No matching titles or messages.';
}

function useResultPagination(current: Results | undefined) {
  const list = useRef<HTMLUListElement>(null);
  const pending = useRef<{ index: number; query: string; button: HTMLButtonElement }>(undefined);
  useEffect(() => {
    const next = pending.current;
    if (!next || current?.busy) return;
    pending.current = undefined;
    if (current?.query !== next.query) return;
    const { button, index } = next;
    const { activeElement, body } = button.ownerDocument;
    if (activeElement === button || (!button.isConnected && activeElement === body))
      list.current?.children.item(index)?.querySelector('button')?.focus();
  }, [current]);
  return {
    list,
    remember(this: void, button: HTMLButtonElement) {
      if (current?.page && button.ownerDocument.activeElement === button)
        pending.current = { button, index: current.page.hits.length, query: current.query };
    },
  };
}

export function ConversationSearchResults({
  search,
  folder,
  open,
}: {
  search: ConversationSearch;
  folder: string | undefined;
  open: (hit: ConversationSearchHit) => void;
}) {
  const { current } = search;
  const hits = current?.page?.hits ?? [];
  const pagination = useResultPagination(current);
  const folderName = folder?.split(/[\\/]/u).filter(Boolean).at(-1) ?? folder;
  return (
    <section aria-label="Search results">
      <h2 className="px-3 pt-4 pb-1 text-xs font-semibold text-muted">Search results</h2>
      {folderName && (
        <p title={folder} className="truncate px-3 pb-2 text-xs text-muted">
          In {folderName}
        </p>
      )}
      <p role="status" className={hits.length ? 'sr-only' : 'px-3 py-2 text-sm text-muted'}>
        {searchStatus(current, hits.length)}
      </p>
      <ul ref={pagination.list}>
        {hits.map((hit) => (
          <SearchResult key={`${hit.conversation.id}:${hit.sequence ?? 0}`} hit={hit} open={open} />
        ))}
      </ul>
      {current?.failed && (
        <p role="alert" className="px-3 py-2 text-sm text-bad">
          Search could not be completed.
        </p>
      )}
      <MoreResults search={search} remember={pagination.remember} />
    </section>
  );
}

function MoreResults({
  search,
  remember,
}: {
  search: ConversationSearch;
  remember: (button: HTMLButtonElement) => void;
}) {
  const { current } = search;
  if (!current?.page?.nextCursor && !current?.failed) return null;
  const next = () => {
    if (current.busy) return;
    if (current.page) search.loadMore();
    else search.retry();
  };
  return (
    <button
      type="button"
      aria-disabled={current.busy}
      className={`${resultButton} text-muted aria-disabled:cursor-default`}
      onClick={(event) => {
        if (!current.busy) remember(event.currentTarget);
        next();
      }}
    >
      {current.busy ? 'Searching…' : current.failed ? 'Try again' : 'Show more results'}
    </button>
  );
}
