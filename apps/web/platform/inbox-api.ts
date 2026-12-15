import type { InboxDetail, InboxKind, InboxPage } from '@ovh/core/contracts';

export interface InboxAccess {
  list(kind: InboxKind, cursor: string | undefined, signal: AbortSignal): Promise<InboxPage>;
  detail(id: string, offset: number, signal: AbortSignal): Promise<InboxDetail | null>;
  hide(id: string): Promise<void>;
}

export function readInbox(
  fetch: typeof globalThis.fetch,
  json: <T>(response: Response) => Promise<T>,
): InboxAccess {
  const base = '/v1/inbox';
  return {
    list(kind, cursor, signal) {
      const params = new URLSearchParams({ kind });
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
