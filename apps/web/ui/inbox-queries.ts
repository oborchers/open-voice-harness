import { useCallback, useMemo } from 'react';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import type { InboxAccess } from '../platform/inbox-api';
import { refresh } from '../platform/server-state';
import { reportSeen, type SeenVersion } from './seen-reports';
import type { Ports } from './hooks';
import type {
  InboxDetail,
  InboxItem,
  InboxKind,
  InboxPage,
  InboxReadFilter,
} from '@ovh/core/contracts';

const lists = ['inbox', 'list'];
// Outside the 'inbox' prefix: an opened text is read once and held. A newer content
// revision shows in the list, and the reader reopens the entry to read it.
const detailKey = (id: string) => ['inbox-detail', id];

/** Which side of the read preference an entry belongs to. Unknown counts as read. */
export const sideOf = (item: InboxItem): InboxReadFilter =>
  item.readState === 'unread' ? 'unread' : 'read';

function editLists(client: QueryClient, edit: (items: InboxItem[]) => InboxItem[]) {
  client.setQueriesData<InfiniteData<InboxPage>>(
    { queryKey: lists },
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((page) => ({ ...page, items: edit(page.items) })),
      },
  );
}

/** Put an entry the server just returned in place of the cached one. Texts stay. */
function replaceItem(client: QueryClient, saved: InboxItem) {
  editLists(client, (items) => items.map((item) => (item.id === saved.id ? saved : item)));
  client.setQueryData<InfiniteData<InboxDetail | null>>(
    detailKey(saved.id),
    (data) =>
      data && {
        ...data,
        pages: data.pages.map((part) =>
          part && part.item.readRevision === saved.readRevision ? { ...part, item: saved } : part,
        ),
      },
  );
}

/** Stop reads that began before a write, so an older answer cannot undo it, then read again. */
async function written(client: QueryClient, write?: () => void) {
  await client.cancelQueries({ queryKey: ['inbox'] });
  write?.();
  refresh(client, 'inbox');
}

export function useInboxStatus({ api }: Ports, enabled: boolean) {
  const client = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: ['inbox', 'status'],
    queryFn: ({ signal }) => api.inbox.status(signal),
    enabled,
  });
  return {
    count: data?.unreadCount,
    counts: data?.counts,
    failed: isError,
    refresh: () => refresh(client, 'inbox'),
  };
}

export function useInboxList(access: InboxAccess, kind: InboxKind, readState: InboxReadFilter) {
  const query = useInfiniteQuery({
    queryKey: [...lists, kind, readState],
    queryFn: ({ pageParam, signal }) => access.list(kind, readState, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    refetchOnMount: 'always',
  });
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  return { query, items };
}

/** The opened entry's text, in parts of one content revision. */
export function useInboxDetail(access: InboxAccess, id: string) {
  const client = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: detailKey(id),
    queryFn: async ({ pageParam, signal }) => {
      const part = await access.detail(id, pageParam, signal);
      // The row shows what the opened entry now says about itself.
      if (part && !pageParam) replaceItem(client, part.item);
      return part;
    },
    initialPageParam: 0,
    getNextPageParam: (part) => part?.nextOffset,
    // Folding drops the text, so reopening reads it afresh.
    gcTime: 0,
  });
  const parts = query.data?.pages ?? [];
  const [first] = parts;
  const other = parts.findIndex(
    (part) => !part || part.item.readRevision !== first?.item.readRevision,
  );
  const kept = other < 0 ? parts : parts.slice(0, other);
  // `undefined` while loading, `null` when the original is gone.
  const detail = first && { ...kept.at(-1)!, text: kept.map((part) => part!.text).join('') };
  return { query, detail, changed: other > 0 };
}

/** Tell the server that the user has a version on a visible page. */
export function useReportSeen(access: InboxAccess) {
  const client = useQueryClient();
  return useCallback(
    (version: SeenVersion, saved?: (item: InboxItem) => void) => {
      const show = (items: InboxItem[], each: (item: InboxItem) => void) =>
        written(client, () => {
          for (const item of items) {
            each(item);
            replaceItem(client, item);
          }
        });
      reportSeen({ client, inbox: access, show }, version, saved);
    },
    [client, access],
  );
}

export function useSetRead(access: InboxAccess) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({
      item,
      readState,
      saved,
    }: {
      item: InboxItem;
      readState: 'read' | 'unread';
      saved: (item: InboxItem) => void;
    }) => {
      const next = await access.setRead(item, readState);
      await written(client, () => {
        saved(next);
        replaceItem(client, next);
      });
    },
  });
}

export function useReadAll(access: InboxAccess) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await access.readAll();
      await written(client);
    },
  });
}

/** Remove a hidden entry from every cached list. */
export function useForgetEntry() {
  const client = useQueryClient();
  return (id: string) =>
    void written(client, () =>
      editLists(client, (items) => items.filter((item) => item.id !== id)),
    );
}
