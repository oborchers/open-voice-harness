import { InputError } from '@ovh/core/contracts';
import { Conflict, conversationId } from '@ovh/core';
import type { Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  ConversationAttachments,
  ConversationId,
  ConversationSelection,
  ConversationView,
  SessionId,
  Task,
} from '@ovh/core/contracts';

export interface ConversationControl {
  current(): SessionId;
  select(id: SessionId): void;
  remove(id: SessionId): void;
  prepareDelete?(id: SessionId): (() => void) | undefined;
}
export class ConversationBusy extends Conflict {
  constructor(readonly tasks: Task[]) {
    super('Conversation has unfinished agent tasks');
  }
}
export function isConversationPath(path: string): boolean {
  return path === '/v1/conversations' || path.startsWith('/v1/conversations/');
}
function integer(url: URL, name: string, fallback: number, max: number): number {
  const value = url.searchParams.get(name);
  if (value === null) return fallback;
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > max ||
    (name === 'limit' && Number(value) < 1)
  )
    throw new InputError(`Invalid ${name}`);
  return Number(value);
}
function attachmentStatus(page: ConversationView, files: ConversationAttachments): void {
  const prefix = `/v1/conversations/${page.conversation.id}/attachments/`;
  for (const entry of page.entries) {
    for (const attachment of entry.attachments ?? []) {
      if (!attachment.reference.startsWith(prefix)) continue;
      const suffix = attachment.reference.slice(prefix.length);
      if (!/^upl_[0-9A-HJKMNP-TV-Z]{26}$/u.test(suffix)) continue;
      const exists = files.exists(page.conversation.sessionId, parseId('upl', suffix));
      attachment.availability = exists ? 'available' : 'missing';
    }
  }
}

function readPage(
  { store, folder, attachments }: ConversationApiOptions,
  url: URL,
  id: ConversationId,
): Response {
  const page = store.conversations.page(
    folder,
    id,
    integer(url, 'limit', 50, 100),
    integer(url, 'cursor', 0, Number.MAX_SAFE_INTEGER),
  );
  if (attachments && url.searchParams.get('includeAttachmentStatus') === 'true')
    attachmentStatus(page, attachments);
  return Response.json(page);
}

interface ConversationApiOptions {
  store: Store;
  folder: string;
  control: ConversationControl;
  transport: 'websocket' | 'webrtc' | (() => 'websocket' | 'webrtc');
  attachments?: ConversationAttachments | undefined;
}

export function conversationApi(options: ConversationApiOptions) {
  const { store, folder, control } = options;
  const selection = (id: SessionId) =>
    voiceSelection(store, folder, id, selectedTransport(options.transport));
  return (request: Request, sender: string): Response | undefined => {
    const url = new URL(request.url);
    if (!isConversationPath(url.pathname)) return;
    const match = /^\/v1\/conversations(?:\/([^/]+)(?:\/(resume|usage))?)?$/.exec(url.pathname);
    if (!match) return Response.json({ error: 'Route not found' }, { status: 404 });
    const id = match[1] ? parseId('conv', match[1]) : undefined;
    const action = id ? (match[2] ?? 'item') : 'collection';
    const operation = `${request.method}:${action}`;
    if (request.method === 'GET') return readConversation(options, url, action, id);
    if (!['POST:collection', 'POST:resume', 'DELETE:item'].includes(operation))
      return Response.json({ error: 'Route not found' }, { status: 404 });
    let removed: SessionId | undefined, replacement: SessionId | undefined;
    let rollback: (() => void) | undefined;
    let result: unknown;
    try {
      result = store.mutate(
        `${sender}:conversation:${folder}:${url.pathname}`,
        request.headers.get('idempotency-key') ?? '',
        request.method,
        () => {
          if (operation === 'POST:collection') {
            const session = store.create(folder);
            control.select(session.id);
            return selection(session.id);
          }
          const conversation = store.conversations.get(folder, id!);
          if (operation === 'POST:resume') {
            control.select(conversation.sessionId);
            return selection(conversation.sessionId);
          }
          const tasks = store.snapshot(conversation.sessionId).tasks;
          if (tasks.length) throw new ConversationBusy(tasks);
          if (store.typed.pending(conversation.sessionId))
            throw new Conflict('Conversation has unfinished typed messages');
          rollback = control.prepareDelete?.(conversation.sessionId);
          if (control.current() === conversation.sessionId) replacement = store.create(folder).id;
          removed = conversation.sessionId;
          store.conversations.remove(conversation.sessionId);
          return { deletedId: id!, selectedId: conversationId(replacement ?? control.current()) };
        },
      );
    } catch (error) {
      rollback?.();
      throw error;
    }
    if (replacement) control.select(replacement);
    if (removed) control.remove(removed);
    return Response.json(result);
  };
}

function readConversation(
  options: ConversationApiOptions,
  url: URL,
  action: string,
  id?: ConversationId,
): Response {
  const { store, folder, attachments } = options;
  if (action === 'collection')
    return Response.json({
      ...store.conversations.list(
        folder,
        integer(url, 'limit', 50, 100),
        integer(url, 'cursor', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
      ),
      ...(attachments ? { attachments: attachments.policy } : {}),
    });
  if (action === 'item') return readPage(options, url, id!);
  if (action !== 'usage') return Response.json({ error: 'Route not found' }, { status: 404 });
  const { sessionId, createdAt } = store.conversations.get(folder, id!);
  return Response.json(
    {
      time: store.voice.calls.total(sessionId),
      costs: store.usage.conversation(sessionId, createdAt),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

function voiceSelection(
  store: Store,
  folder: string,
  id: SessionId,
  transport: 'websocket' | 'webrtc',
): ConversationSelection {
  return {
    conversation: store.conversations.get(folder, conversationId(id)),
    snapshot: store.snapshot(id),
    audio: {
      url: '/v1/audio',
      protocol: 'ovh.audio.v1',
      transport: transport,
      hello: {
        type: 'hello',
        version: 1,
        newStart: true,
        ...(transport === 'webrtc' ? { capabilities: ['rtc'] } : {}),
      },
    },
  };
}

function selectedTransport(value: 'websocket' | 'webrtc' | (() => 'websocket' | 'webrtc')) {
  return typeof value === 'function' ? value() : value;
}
