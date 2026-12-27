import { InputError, textPage } from '../contracts';
import type { ConversationUpdatesInput, Fetched, Message, PendingInput } from '../contracts';
import { askMessageForRequest, subject } from '../message';
import type { ConversationUpdatesMessagesPort } from './ports';
import type { PendingInputs } from '../request';
import { noticeValidity } from '../message';
import { obsoleteProgress } from '../message';
import { readMessageData } from '../validation';

const pageSize = 5;

export function conversationUpdates(
  messages: ConversationUpdatesMessagesPort,
  inputs: PendingInputs,
) {
  const { sessionId, store, clock } = messages.ports;
  return ({ view, offset, id: named }: ConversationUpdatesInput, fetched?: Fetched) => {
    const start = offset ?? 0;
    const id = named ?? null;
    if (view === 'results' || view === 'history')
      return outcomes(messages, { view, offset: start, id }, fetched);
    if (view === 'notices' || view === 'notice_history')
      return notices(messages, { start, id, history: view === 'notice_history' }, fetched);
    const now = Date.parse(clock.now());
    const pending = inputs
      .list()
      .filter((input) => input.expiresAt === undefined || Date.parse(input.expiresAt) > now);
    if (view === 'overview') {
      if (id) throw new InputError('Select questions or notices to read an item');
      const end = store.voice.lastCallEnd(sessionId);
      const results = store.outcomes.counts(sessionId, end?.sequence ?? null);
      const texts = store.inbox.unreadTexts(sessionId, pageSize + 1, start);
      return {
        since: end?.time ?? null,
        results,
        openQuestions: pending.length,
        ...(texts.length && { unreadTexts: page(texts, start) }),
      };
    }
    if (id) return questionDetail(messages, { pending, id, offset: start }, fetched);
    const result = page(
      pending.slice(start, start + pageSize + 1).map((input) => ({
        ...questionTarget(messages, input),
        preview: textPage(input.question, 0, 160).text,
      })),
      start,
    );
    markMessages(messages, result.items, fetched);
    return result;
  };
}

function outcomes(
  messages: ConversationUpdatesMessagesPort,
  { view, offset, id }: { view: 'history' | 'results'; offset: number; id: string | null },
  fetched?: Fetched,
) {
  if (id) throw new InputError('Read a result with its linked result tool');
  const { sessionId, store } = messages.ports;
  const end = store.voice.lastCallEnd(sessionId);
  const items = store.outcomes.page(sessionId, {
    boundary: end?.sequence ?? null,
    history: view === 'history',
    limit: pageSize + 1,
    offset,
  });
  const refs = items.slice(0, pageSize).map((item) => ({
    id: 'taskId' in item ? item.taskId : item.callId,
    revision: item.sequence,
  }));
  store.inbox.read.conveyed(sessionId, refs, 'conversation_updates');
  fetched?.('conversation_updates', refs);
  const result = {
    since: end?.time ?? null,
    ...page(
      items.map(({ sequence: _revision, ...item }) => item),
      offset,
    ),
  };
  if (view === 'history') return result;
  const counts = store.outcomes.counts(sessionId, end?.sequence ?? null);
  const count = Object.values(counts).reduce(
    (total, states) => total + Object.values(states).reduce((sum, value) => sum + value, 0),
    0,
  );
  return {
    ...result,
    history: { count, view: 'history', offset: 0, id: null },
  };
}

function questionDetail(
  messages: ConversationUpdatesMessagesPort,
  { pending, id, offset }: { pending: PendingInput[]; id: string; offset: number },
  fetched?: Fetched,
) {
  const found = pending
    .map((input) => ({ target: questionTarget(messages, input), input }))
    .find((item) => item.target.id === id);
  if (!found) throw new InputError('Question is not open in this conversation');
  const { target, input } = found;
  markMessages(messages, [target], fetched);
  return {
    ...target,
    ...readText(input.question, offset),
    options: input.options.map((option) => ({ ...option })),
    ...(input.approval ? { approval: { ...input.approval } } : {}),
    ...(input.workingFolder ? { workingFolder: input.workingFolder } : {}),
  };
}

function questionTarget(messages: ConversationUpdatesMessagesPort, input: PendingInput) {
  const { store } = messages.ports;
  const record = store.record(input.requestId);
  const messageId = record && askMessageForRequest(store, record);
  const details = messageId ? messages.get(messageId).details : undefined;
  return {
    id: messageId ?? input.requestId,
    source: textPage(input.source, 0, 160).text,
    sourceRef: details?.sourceRef ?? null,
    taskId: input.taskId ?? input.relatedTaskId ?? null,
    kind: input.kind,
    ...subject(details ?? {}),
  };
}

function notices(
  messages: ConversationUpdatesMessagesPort,
  { start, id, history }: { start: number; id: string | null; history: boolean },
  fetched?: Fetched,
) {
  const { store, sessionId, clock } = messages.ports;
  const asOf = clock.now();
  const now = Date.parse(asOf);
  const describe = (message: Message) => {
    const details = readMessageData(message.data);
    if (!details) return;
    const validity = noticeValidity(message, details, now);
    if (!validity) return;
    if (
      !history &&
      (validity !== 'current' ||
        details.only_if_active ||
        obsoleteProgress(store, message, details))
    )
      return;
    return {
      details,
      reference: {
        id: message.id,
        source: details.sender,
        ...subject(details),
        sourceRef: details.sourceRef ?? null,
        taskId: details.taskId ?? null,
        createdAt: details.createdAt,
        expiresAt: details.expiresAt ?? null,
        invalidatedAt: details.noticeInvalidation?.at ?? null,
        validity,
        deliveryState: message.state,
        ...(details.files && { files: details.files.map((file) => ({ ...file })) }),
      },
    };
  };
  if (id) {
    const record = store.record(id);
    const item =
      record?.id.startsWith('msg_') && record.sessionId === sessionId
        ? describe(record as Message)
        : undefined;
    if (!item) throw new InputError('Notice is unavailable in this conversation');
    markMessages(messages, [item.reference], fetched);
    return { asOf, ...item.reference, ...readText(item.details.text, start) };
  }
  const tasks = new Set<string>();
  const items = store
    .messages(sessionId)
    .reverse()
    .flatMap((message) => {
      const item = describe(message);
      if (!item) return [];
      const { taskId } = item.details;
      if (!history && taskId) {
        if (tasks.has(taskId)) return [];
        tasks.add(taskId);
      }
      return [{ ...item.reference, preview: textPage(item.details.text, 0, 160).text }];
    });
  const result = page(items.slice(start, start + pageSize + 1), start);
  markMessages(messages, result.items, fetched);
  return { asOf, ...result };
}

/** Only messages of other senders carry a read mark. Every returned one was fetched. */
function markMessages(
  messages: ConversationUpdatesMessagesPort,
  items: readonly { id: string }[],
  fetched?: Fetched,
) {
  const { store, sessionId } = messages.ports;
  fetched?.(
    'conversation_updates',
    items.map(({ id }) => ({ id, revision: 0 })),
  );
  store.inbox.read.retrieved(
    sessionId,
    items.flatMap(({ id }) => {
      const record = store.record(id);
      const details = id.startsWith('msg_') ? readMessageData(record?.data) : undefined;
      return details?.principal !== undefined && details.principal !== 'runtime'
        ? [{ id, revision: 0 }]
        : [];
    }),
    messages.ports.clock.now(),
    'conversation_updates',
  );
}

function page<T>(items: T[], offset: number) {
  return {
    items: items.slice(0, pageSize),
    nextOffset: items.length > pageSize ? offset + pageSize : null,
  };
}

function readText(value: string, offset: number) {
  const { text, end } = textPage(value, offset, 4000);
  return { text, nextOffset: end < value.length ? end : null };
}
