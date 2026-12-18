import { InputError, localAttachmentId } from '@ovh/core/contracts';
import {
  Conflict,
  conversationId,
  parseConversationRename,
  parseConversationOrganization,
  parseConversationFolderMove,
  parseConversationFolderName,
} from '@ovh/core';
import type { Store, TranscriptRequest } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  ConversationAttachments,
  ConversationId,
  ConversationSelection,
  ConversationView,
  SessionId,
  Task,
} from '@ovh/core/contracts';

import { readJson } from './request-json';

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
  return boundedInteger(value, name, max, name === 'cursor' ? 0 : 1);
}
function boundedInteger(value: string, name: string, max: number, min: number): number {
  const result = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(result) || result > max || result < min)
    throw new InputError(`Invalid ${name}`);
  return result;
}
function pageFiles(
  page: ConversationView,
  store: Store,
  files: ConversationAttachments | undefined,
): void {
  const { id: conversation, sessionId } = page.conversation;
  const checked = new Map<string, ReturnType<ConversationAttachments['availability']>>();
  for (const entry of page.entries) {
    if (files) checkUploads(files, page.conversation, entry.attachments ?? [], checked);
    if (entry.toolEvent?.kind !== 'agent_result' || !entry.taskId) continue;
    const results = store.acpOutput.files(sessionId, conversation, entry.taskId);
    if (files) for (const result of results) result.availability = 'available';
    if (results.length) entry.attachments = [...(entry.attachments ?? []), ...results];
  }
}

function checkUploads(
  files: ConversationAttachments,
  conversation: ConversationView['conversation'],
  attachments: NonNullable<ConversationView['entries'][number]['attachments']>,
  checked: Map<string, ReturnType<ConversationAttachments['availability']>>,
): void {
  for (const attachment of attachments) {
    delete attachment.availability;
    delete attachment.availabilityIssue;
    const id = localAttachmentId(attachment.reference, conversation.id);
    if (!id) continue;
    const status = checked.get(id) ?? files.availability(conversation.sessionId, id);
    checked.set(id, status);
    if (status === 'available' || status === 'missing') attachment.availability = status;
    else attachment.availabilityIssue = status;
  }
}

/** One position is asked for at a time: after a cursor, before or around a sequence, or the newest. */
function transcriptRequest(url: URL): TranscriptRequest {
  const { searchParams: query } = url;
  const latest = query.get('latest');
  if (latest !== null && latest !== 'true' && latest !== 'false')
    throw new InputError('Invalid latest');
  const named = ['cursor', 'before', 'around'].filter((name) => query.has(name));
  if (latest === 'true') named.push('latest');
  if (named.length > 1) throw new InputError('Use only one of cursor, before, around and latest');
  const max = Number.MAX_SAFE_INTEGER;
  if (latest === 'true') return { latest: true };
  if (query.has('before'))
    return { before: boundedInteger(query.get('before')!, 'before', max, 1) };
  if (query.has('around'))
    return { around: boundedInteger(query.get('around')!, 'around', max, 0) };
  return { after: integer(url, 'cursor', 0, max) };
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
    transcriptRequest(url),
  );
  const check = url.searchParams.get('includeAttachmentStatus') === 'true';
  pageFiles(page, store, check ? attachments : undefined);
  return Response.json(page, check ? { headers: { 'Cache-Control': 'no-store' } } : undefined);
}

function searchCursor(value: string | null) {
  if (value === null) return;
  const [ordinal, sequence] = value.split(':').map(Number);
  if (
    !/^[1-9]\d{0,15}:(?:0|[1-9]\d{0,15})$/.test(value) ||
    !Number.isSafeInteger(ordinal) ||
    !Number.isSafeInteger(sequence)
  )
    throw new InputError('Invalid search cursor');
  return { ordinal: ordinal!, sequence: sequence! };
}

async function searchConversations(
  { store, folder, searchYield }: ConversationApiOptions,
  url: URL,
  signal: AbortSignal,
  allowed: () => boolean,
): Promise<Response> {
  const text = url.searchParams.get('q');
  if (text === null || Array.from(text).length > 200) throw new InputError('Invalid search query');
  const limit = integer(url, 'limit', 20, 100);
  const after = searchCursor(url.searchParams.get('cursor'));
  const page = await store.conversations.search(folder, { text, limit, after }, async () => {
    await searchYield?.();
    return !signal.aborted && allowed();
  });
  if (signal.aborted) return new Response(null, { status: 499 });
  if (!allowed()) return credentialExpired();
  return Response.json(page, {
    headers: { 'Cache-Control': 'no-store' },
  });
}

interface ConversationApiOptions {
  store: Store;
  searchYield?: (() => Promise<void>) | undefined;
  folder: string;
  control: ConversationControl;
  transport: 'websocket' | 'webrtc' | (() => 'websocket' | 'webrtc');
  attachments?: ConversationAttachments | undefined;
}

export function conversationApi(options: ConversationApiOptions) {
  return async (request: Request, sender: { principal: string; valid: () => boolean }) => {
    const url = new URL(request.url);
    if (!isConversationPath(url.pathname)) return;
    const folders = /^\/v1\/conversations\/folders(?:\/([^/]+))?$/.exec(url.pathname);
    if (folders) return folderApi(options, request, url, sender, folders[1]);
    const move = /^\/v1\/conversations\/([^/]+)\/folder$/.exec(url.pathname);
    if (move && request.method === 'PUT')
      return moveConversation(options, request, parseId('conv', move[1]!), sender.valid);
    if (url.pathname === '/v1/conversations/search' && request.method === 'GET')
      return searchConversations(options, url, request.signal, sender.valid);
    const match = /^\/v1\/conversations(?:\/([^/]+)(?:\/(resume|usage|organization))?)?$/.exec(
      url.pathname,
    );
    if (!match) return Response.json({ error: 'Route not found' }, { status: 404 });
    const id = match[1] ? parseId('conv', match[1]) : undefined;
    const action = id ? (match[2] ?? 'item') : 'collection';
    const operation = `${request.method}:${action}`;
    if (request.method === 'GET') return readConversation(options, url, action, id);
    if (operation === 'PATCH:item') return renameConversation(options, request, id!, sender.valid);
    if (operation === 'PATCH:organization')
      return organizeConversation(options, request, id!, sender.valid);
    if (!['POST:collection', 'POST:resume', 'DELETE:item'].includes(operation))
      return Response.json({ error: 'Route not found' }, { status: 404 });
    return mutateConversation(options, request, url, sender.principal, { operation, id });
  };
}

async function folderApi(
  { store, folder }: ConversationApiOptions,
  request: Request,
  url: URL,
  sender: { principal: string; valid: () => boolean },
  key: string | undefined,
): Promise<Response> {
  const id =
    key === undefined ? undefined : boundedInteger(key, 'folder ID', Number.MAX_SAFE_INTEGER, 1);
  const folders = store.conversations.folders;
  const scope = `${sender.principal}:conversation-folders:${folder}:${url.pathname}`;
  const replay = <T>(fingerprint: string, action: () => T) =>
    store.mutate(scope, request.headers.get('idempotency-key') ?? '', fingerprint, action);
  if (id === undefined && request.method === 'GET')
    return Response.json(
      folders.list(
        folder,
        integer(url, 'cursor', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
        integer(url, 'limit', 50, 100),
      ),
    );
  if (id !== undefined && request.method === 'DELETE')
    return Response.json(replay('DELETE', () => folders.remove(folder, id)));
  if (
    (id === undefined && request.method === 'POST') ||
    (id !== undefined && request.method === 'PATCH')
  ) {
    const name = parseConversationFolderName(await readJson(request)).name.trim();
    if (!sender.valid()) return credentialExpired();
    const result =
      id === undefined
        ? replay(`POST:${name}`, () => folders.create(folder, name))
        : store.transaction(() => folders.rename(folder, id, name));
    return Response.json(result);
  }
  return Response.json({ error: 'Route not found' }, { status: 404 });
}

function credentialExpired(): Response {
  return Response.json({ error: 'Credential expired or revoked' }, { status: 401 });
}

async function moveConversation(
  { store, folder }: ConversationApiOptions,
  request: Request,
  id: ConversationId,
  allowed: () => boolean,
): Promise<Response> {
  const { folderId } = parseConversationFolderMove(await readJson(request));
  if (!allowed()) return credentialExpired();
  const conversations = store.conversations;
  return Response.json(
    store.transaction(() => {
      const { sessionId } = conversations.get(folder, id);
      conversations.folders.move(folder, sessionId, folderId);
      return conversations.get(folder, id);
    }),
  );
}

function mutateConversation(
  options: ConversationApiOptions,
  request: Request,
  url: URL,
  principal: string,
  { operation, id }: { operation: string; id: ConversationId | undefined },
) {
  const { store, folder, control } = options;
  const reuse = operation === 'POST:collection' && url.searchParams.get('reuseEmpty') === 'true';
  const selection = (id: SessionId) =>
    voiceSelection(store, folder, id, selectedTransport(options.transport));
  let removed: SessionId | undefined, replacement: SessionId | undefined;
  let rollback: (() => void) | undefined;
  let result: unknown;
  try {
    result = store.mutate(
      `${principal}:conversation:${folder}:${url.pathname}`,
      request.headers.get('idempotency-key') ?? '',
      reuse ? 'POST:reuseEmpty' : request.method,
      () => {
        if (operation === 'POST:collection') {
          const current = control.current();
          if (reuse && store.conversations.unused(current)) return selection(current);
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
        // The stored selection can differ from the runtime selection; never leave a folder without one.
        if (replacement === undefined && store.conversations.selected(folder) === undefined)
          store.conversations.select(folder, control.current());
        store.recordEvent(replacement ?? control.current(), 'inbox.changed', {});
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
}

async function renameConversation(
  { store, folder }: ConversationApiOptions,
  request: Request,
  id: ConversationId,
  allowed: () => boolean,
): Promise<Response> {
  const { title } = parseConversationRename(await readJson(request));
  if (!allowed()) return credentialExpired();
  const conversation = store.transaction(() => {
    const result = store.conversations.rename(folder, id, title.trim());
    store.recordEvent(result.sessionId, 'conversation.title', result);
    return result;
  });
  return Response.json(conversation);
}

async function organizeConversation(
  { store, folder }: ConversationApiOptions,
  request: Request,
  id: ConversationId,
  allowed: () => boolean,
): Promise<Response> {
  const change = parseConversationOrganization(await readJson(request));
  if (!allowed()) return credentialExpired();
  return Response.json(store.transaction(() => store.conversations.organize(folder, id, change)));
}

function archiveFilter(url: URL): boolean {
  const archived = url.searchParams.get('archived');
  if (archived === null || archived === 'false') return false;
  if (archived !== 'true') throw new InputError('Invalid archived filter');
  return true;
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
        url.searchParams.has('folderId')
          ? integer(url, 'folderId', 0, Number.MAX_SAFE_INTEGER)
          : undefined,
        archiveFilter(url),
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
