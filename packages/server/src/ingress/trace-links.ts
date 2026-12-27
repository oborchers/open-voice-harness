import type {
  Attempt,
  Call,
  Event,
  Message,
  Record as StateRecord,
  Request,
  SessionId,
  Task,
  ToolCallData,
  TypedMessage,
} from '@ovh/core/contracts';
import { InputError, parseId } from '@ovh/core/contracts';

/** What a trace reads. Every lookup is exact: an ID in a known field, never a text match. */
export interface TraceSource {
  record(id: string): StateRecord | undefined;
  messagesAbout(session: SessionId, id: string): StateRecord[];
  attemptsOf(session: SessionId, message: string): StateRecord[];
  submittersOf(session: SessionId, task: string): StateRecord[];
  typed(id: string): { sessionId: SessionId; message: TypedMessage } | undefined;
  typedCalls(session: SessionId, typed: string): StateRecord[];
  isRead(session: SessionId, id: string): boolean;
  events(types: readonly string[], ids: readonly string[], from: number): Event[];
  createdAt(call: string): number | undefined;
  seqAt(time: string): number | undefined;
  providerOpened(session: SessionId): Event[];
  batchLead(attempt: string, from: number): string;
  recentCalls(limit: number): string[];
  continuedAfter(
    session: SessionId,
    providerGen: number,
    response: string,
    seqs: { requested: number; stored: number },
  ): string | undefined;
}

export interface Delivery {
  message: Message;
  attempts: Attempt[];
}

/** One piece of work and everything that is stored about it. */
export interface Subject {
  id: string;
  sessionId: SessionId;
  call?: Call & { data: ToolCallData };
  task?: Task;
  request?: Request;
  typed?: TypedMessage;
  /** Tool calls of a typed message. */
  typedCalls: Call[];
  deliveries: Delivery[];
}

const kinds = ['call', 'task', 'msg', 'att', 'req', 'txt'] as const;

/** The task that an `agent_submit` result names in its own field. */
export function submittedTask(call: Call): string | undefined {
  const data = call.data as unknown as ToolCallData;
  if (data.name !== 'agent_submit' || !data.result) return;
  try {
    const { result } = JSON.parse(data.result.text) as { result?: { taskId?: unknown } };
    if (typeof result?.taskId === 'string') return result.taskId;
  } catch {
    return;
  }
}

export function findSubject(source: TraceSource, id: string): Subject {
  const kind = kinds.find((prefix) => id.startsWith(`${prefix}_`));
  if (!kind)
    throw new InputError(
      'Trace a call_, task_, msg_, att_, req_ or txt_ ID, or a call from ovh trace --calls',
    );
  parseId(kind, id);
  if (kind === 'txt') return typedSubject(source, id);
  const record = source.record(id);
  if (!record) throw new InputError(`Not found: ${id}`);
  if (kind === 'att') return findSubject(source, (record as Attempt).data.messageId);
  if (kind === 'msg') return messageSubject(source, record as Message);
  const subject = base(id, record.sessionId);
  if (kind === 'call') addCall(source, subject, record as Call);
  else if (kind === 'task') addTask(source, subject, record as Task);
  else subject.request = record as Request;
  return withDeliveries(source, subject);
}

function base(id: string, sessionId: SessionId): Subject {
  return { id, sessionId, typedCalls: [], deliveries: [] };
}

function addCall(source: TraceSource, subject: Subject, call: Call): void {
  subject.call = call as Subject['call'] & Call;
  const task = submittedTask(call);
  const record = task ? source.record(task) : undefined;
  if (record) subject.task = record as Task;
}

function addTask(source: TraceSource, subject: Subject, task: Task): void {
  subject.task = task;
  const call = source
    .submittersOf(task.sessionId, task.id)
    .find((record) => submittedTask(record as Call) === task.id);
  if (call) subject.call = call as Subject['call'] & Call;
}

/** A message about other work shows that work. Any other message stands alone. */
function messageSubject(source: TraceSource, message: Message): Subject {
  const data = message.data as { originId?: string; requestId?: string };
  const origin = data.originId ?? data.requestId;
  if (origin && /^(call|task|req)_/.test(origin) && source.record(origin))
    return findSubject(source, origin);
  const subject = base(message.id, message.sessionId);
  subject.deliveries = [delivery(source, message)];
  return subject;
}

function typedSubject(source: TraceSource, id: string): Subject {
  const typed = source.typed(id);
  if (!typed) throw new InputError(`Not found: ${id}`);
  const subject = base(id, typed.sessionId);
  subject.typed = typed.message;
  subject.typedCalls = source.typedCalls(typed.sessionId, id) as Call[];
  return subject;
}

function delivery(source: TraceSource, message: Message): Delivery {
  return {
    message,
    attempts: source.attemptsOf(message.sessionId, message.id) as Attempt[],
  };
}

function withDeliveries(source: TraceSource, subject: Subject): Subject {
  const about = [subject.call?.id, subject.task?.id, subject.request?.id].filter(Boolean);
  const messages = new Map<string, Message>();
  for (const id of about)
    for (const message of source.messagesAbout(subject.sessionId, id!))
      messages.set(message.id, message as Message);
  subject.deliveries = [...messages.values()].map((message) => delivery(source, message));
  return subject;
}
