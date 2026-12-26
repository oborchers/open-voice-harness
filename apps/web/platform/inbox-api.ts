import type {
  InboxDetail,
  InboxKind,
  InboxPage,
  InboxItem,
  InboxReadFilter,
  InboxSeen,
  InboxSeenReport,
  InboxStatus,
} from '@ovh/core/contracts';

export interface InboxAccess {
  list(
    kind: InboxKind,
    readState: InboxReadFilter,
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<InboxPage>;
  detail(id: string, offset: number, signal: AbortSignal): Promise<InboxDetail | null>;
  hide(id: string): Promise<void>;
  status(signal: AbortSignal): Promise<InboxStatus>;
  setRead(
    item: Pick<InboxItem, 'id' | 'readRevision'>,
    readState: 'read' | 'unread',
  ): Promise<InboxItem>;
  readAll(): Promise<InboxStatus>;
  seen(report: InboxSeenReport): Promise<InboxSeen>;
}

export function readInbox(
  fetch: typeof globalThis.fetch,
  json: <T>(response: Response) => Promise<T>,
): InboxAccess {
  const base = '/v1/inbox';
  return {
    status(signal) {
      return fetch(`${base}/status`, { credentials: 'same-origin', signal }).then(
        json<InboxStatus>,
      );
    },
    setRead(item, readState) {
      return fetch(`${base}/${encodeURIComponent(item.id)}/read-state`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ readState, readRevision: item.readRevision }),
      }).then(json<InboxItem>);
    },
    readAll() {
      return fetch(`${base}/read-all`, { method: 'POST', credentials: 'same-origin' }).then(
        json<InboxStatus>,
      );
    },
    seen(report) {
      return fetch(`${base}/seen`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report),
      }).then(json<InboxSeen>);
    },
    list(kind, readState, cursor, signal) {
      const params = new URLSearchParams({ kind, readState });
      if (cursor) params.set('cursor', cursor);
      return fetch(`${base}?${params}`, { credentials: 'same-origin', signal }).then(
        json<InboxPage>,
      );
    },
    async detail(id, offset, signal) {
      const response = await fetch(`${base}/${encodeURIComponent(id)}?offset=${offset}`, {
        credentials: 'same-origin',
        signal,
      });
      return response.status === 404 ? null : json<InboxDetail>(response);
    },
    async hide(id) {
      const response = await fetch(`${base}/${encodeURIComponent(id)}/hide`, {
        method: 'PUT',
        credentials: 'same-origin',
      });
      await json(response);
    },
  };
}
