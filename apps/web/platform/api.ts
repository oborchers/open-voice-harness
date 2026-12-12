import type { Task, UserRequestAnswer } from '@ovh/core/contracts';
import type {
  Conversation,
  ConversationPage,
  ConversationSelection,
  ConversationView,
  TranscriptEntry,
} from '@ovh/core/contracts';

export interface Api {
  conversations(cursor?: number): Promise<ConversationPage>;
  /** All transcript pages of one conversation, oldest first. Reading selects nothing. */
  view(id: string): Promise<{ conversation: Conversation; entries: TranscriptEntry[] }>;
  create(): Promise<ConversationSelection>;
  resume(id: string): Promise<ConversationSelection>;
  /** Unfinished tasks block deletion and are returned instead. */
  remove(id: string): Promise<{ busy?: Task[] }>;
  answer(answer: UserRequestAnswer): Promise<void>;
  /** Whether agents currently act without asking. */
  approvalMode(): Promise<'ask' | 'auto'>;
  /** "none" is an unprotected loopback server, the others use browser sign-in. */
  auth(): Promise<'none' | 'signed-in' | 'signed-out'>;
}
export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`Request failed with status ${status}`);
  }
}
const base = '/v1/conversations';

export function httpApi(
  fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
  key: () => string = () => crypto.randomUUID(),
): Api {
  const send = (path: string, method = 'GET', body?: unknown) =>
    fetch(path, {
      method,
      credentials: 'same-origin',
      ...(method === 'GET' ? {} : { headers: { 'Idempotency-Key': key() } }),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  async function json<T>(path: string, method?: string, body?: unknown): Promise<T> {
    const response = await send(path, method, body);
    if (!response.ok) throw new ApiError(response.status);
    return (await response.json()) as T;
  }
  return {
    conversations: (cursor) => json(cursor === undefined ? base : `${base}?cursor=${cursor}`),
    async view(id) {
      const entries: TranscriptEntry[] = [];
      let cursor = 0;
      for (;;) {
        const page = await json<ConversationView>(`${base}/${id}?limit=100&cursor=${cursor}`);
        entries.push(...page.entries);
        if (page.nextCursor === undefined) return { conversation: page.conversation, entries };
        cursor = page.nextCursor;
      }
    },
    create: () => json(base, 'POST'),
    resume: (id) => json(`${base}/${id}/resume`, 'POST'),
    async remove(id) {
      const response = await send(`${base}/${id}`, 'DELETE');
      if (response.status === 409) {
        const conflict = (await response.json()) as { tasks?: Task[] };
        if (conflict.tasks) return { busy: conflict.tasks };
      }
      if (!response.ok) throw new ApiError(response.status);
      return {};
    },
    async answer(value) {
      await json('/v1/requests/answer', 'POST', value);
    },
    async approvalMode() {
      return (await json<{ mode: 'ask' | 'auto' }>('/v1/settings/approvals')).mode;
    },
    async auth() {
      const response = await send('/auth/session');
      if (response.status === 404) return 'none';
      return response.ok ? 'signed-in' : 'signed-out';
    },
  };
}
