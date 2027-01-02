import { InputError, InvalidInput, localAttachmentId } from '@ovh/core/contracts';
import { artifactTopic, Conflict, conversationId, withTaskTopic } from '@ovh/core';
import type { Store, TranscriptRequest } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  ConversationArtifacts,
  ConversationAttachments,
  ConversationId,
  ConversationSelection,
  ConversationView,
  SessionId,
  Task,
} from '@ovh/core/contracts';

import {
  boundedInteger,
  credentialExpired,
  folderApi,
  integer,
  listsChanged,
  moveConversation,
  organizeConversation,
  renameConversation,
} from './conversation-changes-api';

export interface ConversationControl {
  current(): SessionId;
  /** Whether a call runs in the folder, on any device and of any sender. */
  callRunning(): boolean;
  select(id: SessionId): void;
  remove(id: SessionId): void;
  prepareDelete?(id: SessionId): (() => void) | undefined;
}
/** The expected refusal of a selection that would take a running call over. */
class CallRunning extends Conflict {}
export class ConversationBusy extends Conflict {
  constructor(readonly tasks: Task[]) {
    super('Conversation has unfinished agent tasks');
  }
}
export function isConversationPath(path: string): boolean {
  return path === '/v1/conversations' || path.startsWith('/v1/conversations/');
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
    throw new InvalidInput('Invalid latest: field latest must be true or false');
  const named = ['cursor', 'before', 'around'].filter((name) => query.has(name));
  if (latest !== null) named.push('latest');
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
  const artifact = store.artifacts.current(page.conversation.sessionId);
  if (artifact) page.artifact = artifact;
  const check = url.searchParams.get('includeAttachmentStatus') === 'true';
  pageFiles(page, store, check ? attachments : undefined);
  page.entries = page.entries.map((entry) => withTaskTopic(store, entry));
  return Response.json(page, check ? { headers: { 'Cache-Control': 'no-store' } } : undefined);
}

/** The texts of one conversation without their wording. */
function readTexts(store: Store, { sessionId }: { sessionId: SessionId }): Response {
  const texts = store.artifacts.all(sessionId);
  const unread = new Set(
    store.inbox.unreadTexts(sessionId, texts.length, 0).map(({ artifactId }) => artifactId),
  );
  const body: ConversationArtifacts = {
    artifacts: texts.map((artifact) => {
      const { id, state, data } = artifact;
      const { title, revision, changedBy, updatedAt, file } = data;
      const topic = artifactTopic(store, artifact);
      return {
        ...{ id, title, revision, changedBy, updatedAt, state, ...(file && { file }) },
        ...(topic && { topic }),
        unread: unread.has(id),
      };
    }),
  };
  return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
}

function searchCursor(value: string | null) {
  if (value === null) return;
  const [ordinal, sequence] = value.split(':').map(Number);
  if (
    !/^[1-9]\d{0,15}:(?:0|[1-9]\d{0,15})$/.test(value) ||
    !Number.isSafeInteger(ordinal) ||
    !Number.isSafeInteger(sequence)
  )
    throw new InvalidInput('Invalid search cursor: field cursor must come from an earlier answer');
  return { ordinal: ordinal!, sequence: sequence! };
}

async function searchConversations(
  { store, folder, searchYield }: ConversationApiOptions,
  url: URL,
  signal: AbortSignal,
  allowed: () => boolean,
): Promise<Response> {
  const text = url.searchParams.get('q');
  if (text === null || Array.from(text).length > 200)
    throw new InvalidInput('Invalid search query: field q is required, up to 200 characters');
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
  /** Refuses the selection while no live model is configured. */
  liveReady(): void;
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
      return moveConversation(options, request, parseId('conv', move[1]!), sender);
    if (url.pathname === '/v1/conversations/search' && request.method === 'GET')
      return searchConversations(options, url, request.signal, sender.valid);
    const match =
      /^\/v1\/conversations(?:\/([^/]+)(?:\/(resume|usage|organization|artifacts))?)?$/.exec(
        url.pathname,
      );
    if (!match) return Response.json({ error: 'Route not found' }, { status: 404 });
    const id = match[1] ? parseId('conv', match[1]) : undefined;
    const action = id ? (match[2] ?? 'item') : 'collection';
    const operation = `${request.method}:${action}`;
    if (request.method === 'GET') return readConversation(options, url, action, id);
    if (operation === 'PATCH:item') return renameConversation(options, request, id!, sender);
    if (operation === 'PATCH:organization')
      return organizeConversation(options, request, id!, sender);
    if (!['POST:collection', 'POST:resume', 'DELETE:item'].includes(operation))
      return Response.json({ error: 'Route not found' }, { status: 404 });
    return mutateConversation(options, request, url, sender.principal, { operation, id });
  };
}

/** Files live beside the database, so the stored records alone do not show them. */
function reusable({ store, control, attachments }: ConversationApiOptions, id: SessionId): boolean {
  return store.conversations.unused(id) && !control.callRunning() && !attachments?.holds(id);
}

/** Creates or resumes a conversation and selects it. */
function selectConversation(
  options: ConversationApiOptions,
  url: URL,
  operation: string,
  id: ConversationId | undefined,
) {
  const { store, folder, control } = options;
  const selection = (session: SessionId) => {
    options.liveReady();
    return voiceSelection(store, folder, session);
  };
  // A client without a microphone must not take a running call over. Asked inside the mutation, so
  // that a retry of a request that was accepted still gets its answer.
  if (url.searchParams.get('unlessCallRunning') === 'true' && control.callRunning())
    throw new CallRunning('A call is running');
  if (operation === 'POST:resume') {
    const { sessionId } = store.conversations.get(folder, id!);
    control.select(sessionId);
    return selection(sessionId);
  }
  const current = control.current();
  if (url.searchParams.get('reuseEmpty') === 'true' && reusable(options, current))
    return selection(current);
  const session = store.create(folder);
  control.select(session.id);
  listsChanged(store, session.id);
  return selection(session.id);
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
  let removed: SessionId | undefined, replacement: SessionId | undefined;
  let rollback: (() => void) | undefined;
  let result: unknown;
  try {
    result = store.mutate(
      `${principal}:conversation:${folder}:${url.pathname}`,
      request.headers.get('idempotency-key') ?? '',
      reuse ? 'POST:reuseEmpty' : request.method,
      () => {
        if (operation !== 'DELETE:item') return selectConversation(options, url, operation, id);
        const conversation = store.conversations.get(folder, id!);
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
        listsChanged(store, replacement ?? control.current());
        return { deletedId: id!, selectedId: conversationId(replacement ?? control.current()) };
      },
    );
  } catch (error) {
    rollback?.();
    if (error instanceof CallRunning)
      return Response.json({ error: error.message, code: 'call_running' }, { status: 409 });
    throw error;
  }
  if (replacement) control.select(replacement);
  if (removed) control.remove(removed);
  return Response.json(result);
}

function archiveFilter(url: URL): boolean {
  const archived = url.searchParams.get('archived');
  if (archived === null || archived === 'false') return false;
  if (archived !== 'true')
    throw new InvalidInput('Invalid archived filter: field archived must be true or false');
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
  if (action === 'artifacts') return readTexts(store, store.conversations.get(folder, id!));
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

function voiceSelection(store: Store, folder: string, id: SessionId): ConversationSelection {
  return {
    conversation: store.conversations.get(folder, conversationId(id)),
    snapshot: store.snapshot(id),
    audio: {
      url: '/v1/audio',
      protocol: 'ovh.audio.v1',
      hello: { type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] },
    },
  };
}
