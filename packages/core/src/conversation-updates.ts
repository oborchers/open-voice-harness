import { InputError, textPage } from './contracts';
import type { ConversationUpdatesInput, Message, MessageData, PendingInput } from './contracts';
import { askMessageForRequest, type Messages } from './messages';
import type { PendingInputs } from './pending-input';
import { obsoleteProgress } from './message-relevance';
import { parseMessageData } from './validation';

const pageSize = 5;

export function conversationUpdates(messages: Messages, inputs: PendingInputs) {
  const { sessionId, store, clock } = messages.ports;
  return ({ view, offset, id }: ConversationUpdatesInput) => {
    const start = offset ?? 0;
    if (view === 'results' || view === 'history') return outcomes(messages, view, start, id);
    if (view === 'notices') return notices(messages, start, id);
    const now = Date.parse(clock.now());
    const pending = inputs
      .list()
      .filter((input) => input.expiresAt === undefined || Date.parse(input.expiresAt) > now);
    if (view === 'overview') {
      if (id) throw new InputError('Select questions or notices to read an item');
      const end = store.voice.lastCallEnd(sessionId);
      const results = store.outcomes.counts(sessionId, end?.sequence ?? null);
      return { since: end?.time ?? null, results, openQuestions: pending.length };
    }
    if (id) return questionDetail(messages, pending, id, start);
    return page(
      pending.slice(start, start + pageSize + 1).map((input) => ({
        ...questionTarget(messages, input),
        preview: textPage(input.question, 0, 160).text,
      })),
      start,
    );
  };
}

function outcomes(
  messages: Messages,
  view: 'history' | 'results',
  offset: number,
  id: string | null,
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
  return { since: end?.time ?? null, ...page(items, offset) };
}

function questionDetail(messages: Messages, pending: PendingInput[], id: string, offset: number) {
  const found = pending
    .map((input) => ({ target: questionTarget(messages, input), input }))
    .find((item) => item.target.id === id);
  if (!found) throw new InputError('Question is not open in this conversation');
  const { target, input } = found;
  return {
    ...target,
    ...readText(input.question, offset),
    options: input.options.map((option) => ({ ...option })),
    ...(input.approval ? { approval: { ...input.approval } } : {}),
    ...(input.workingFolder ? { workingFolder: input.workingFolder } : {}),
  };
}

function questionTarget(messages: Messages, input: PendingInput) {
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
    answerTool: messageId ? 'ask_answer' : 'request_answer',
  };
}

function notices(messages: Messages, offset: number, id: string | null) {
  const { store, sessionId } = messages.ports;
  if (id) {
    const record = store.record(id);
    if (!record?.id.startsWith('msg_') || record.sessionId !== sessionId)
      throw new InputError('Notice is unavailable in this conversation');
    const message = record as Message;
    const details = parseMessageData(message.data);
    if (!validNotice(messages, message, details))
      throw new InputError('Notice is unavailable in this conversation');
    return { ...noticeRef(message, details), ...readText(details.text, offset) };
  }
  const visible = store
    .messages(sessionId)
    .reverse()
    .flatMap((message) => {
      const details = parseMessageData(message.data);
      return validNotice(messages, message, details) ? [{ message, details }] : [];
    });
  const tasks = new Set<string>();
  const current = visible.filter(({ details: { taskId } }) => {
    if (!taskId) return true;
    if (tasks.has(taskId)) return false;
    tasks.add(taskId);
    return true;
  });
  return page(
    current.slice(offset, offset + pageSize + 1).map(({ message, details }) => ({
      ...noticeRef(message, details),
      preview: textPage(details.text, 0, 160).text,
    })),
    offset,
  );
}

function validNotice(messages: Messages, message: Message, data: MessageData) {
  return (
    data.type === 'notify' &&
    data.principal !== 'runtime' &&
    !data.only_if_active &&
    !['expired', 'withdrawn', 'superseded'].includes(message.state) &&
    !obsoleteProgress(messages.ports.store, message, data)
  );
}

function noticeRef(message: Message, data: MessageData) {
  return {
    id: message.id,
    source: data.sender,
    sourceRef: data.sourceRef ?? null,
    taskId: data.taskId ?? null,
    createdAt: data.createdAt,
    deliveryState: message.state,
  };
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
