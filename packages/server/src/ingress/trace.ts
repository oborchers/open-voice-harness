import { conversationId } from '@ovh/core';
import type { Event, SessionId } from '@ovh/core/contracts';
import {
  acceptance,
  answered,
  contextStages,
  messageStages,
  resultSent,
  type Providers,
} from './trace-delivery';
import { fetchesOf, fetchStages } from './trace-fetch';
import { findSubject, type Subject, type TraceSource } from './trace-links';
import { Evidence, fields, stage, type Stage } from './trace-stage';
import { callStages, replyStage, taskPolls, taskStages } from './trace-work';

export type { TraceSource } from './trace-links';
export type { Stage } from './trace-stage';

/** The stages of one piece of work, without any of its texts. */
export interface Trace {
  id: string;
  conversationId: string;
  name: string;
  related: string[];
  lastProof: Stage | null;
  firstMissing: Stage | null;
  stages: Stage[];
  notes: string[];
  polls?: { count: number; first?: string; last: string };
}

const eventTypes = [
  'record.changed',
  'tool.requested',
  'tool.running',
  ...['succeeded', 'failed', 'denied', 'cancelled', 'unknown', 'timeout', 'unavailable'].map(
    (state) => `tool.${state}`,
  ),
  'tool.needs auth',
  'mcp.observation',
  'live.injectAck',
  'live.injectSent',
  'live.task_result_context',
  'live.toolResultDelivery',
  'conversation.message',
  'content.fetched',
  'conversation.reply_failed',
];

/** Whether an adapter reports no acceptance of context, as its capabilities declare. */
export type Receiptless = (adapter: string) => boolean;

export function traceWork(source: TraceSource, id: string, receiptless: Receiptless): Trace {
  return traces(source, [id], receiptless)[0]!;
}

/** The newest tool calls, each with its trace. */
export function recentTraces(source: TraceSource, receiptless: Receiptless, limit = 20): Trace[] {
  return traces(source, source.recentCalls(limit), receiptless);
}

/** Reads the events of all subjects at once, so a long history is passed over only once. */
function traces(source: TraceSource, ids: readonly string[], receiptless: Receiptless): Trace[] {
  if (!ids.length) return [];
  const subjects = ids.map((id) => findSubject(source, id));
  const providers = providersOf(source, receiptless);
  const wanted = subjects.flatMap((subject) => [
    ...subjectIds(subject),
    ...subject.deliveries.flatMap((entry) =>
      entry.attempts.map((attempt) => providers.envelope(attempt, entry.message.data as never)),
    ),
  ]);
  const from = Math.min(...subjects.map((subject) => firstSeq(source, subject)));
  // The calls that read this work, whose own delivery then belongs to the evidence.
  const reads = fetchesOf(
    source.events(['content.fetched'], [], from),
    new Set(wanted.map(String)),
  );
  wanted.push(...reads.map(({ callId }) => callId));
  // A typed reply records its failure under the message's own ID.
  for (const id of [...subjects.map((subject) => subject.call?.id), ...wanted.map(String)]) {
    const typed = id && fields(source.record(String(id))?.data)['typedMessageId'];
    if (typeof typed === 'string') wanted.push(typed);
  }
  const evidence = new Evidence(source.events(eventTypes, wanted, from));
  return subjects.map((subject) => assemble(source, subject, evidence, providers));
}

function providersOf(source: TraceSource, receiptless: Receiptless): Providers {
  const opened = new Map<SessionId, Event[]>();
  const leads = new Map<string, string>();
  return {
    withoutReceipts(session, providerGen) {
      const events = opened.get(session) ?? source.providerOpened(session);
      opened.set(session, events);
      return events.some((event) => {
        const { adapter } = fields(event.data);
        return (
          event.providerGen === providerGen && typeof adapter === 'string' && receiptless(adapter)
        );
      });
    },
    envelope(attempt, message) {
      if (!message.originId?.startsWith('task_')) return attempt.id;
      const from = source.seqAt(attempt.data.createdAt) ?? 0;
      const lead = leads.get(attempt.id) ?? source.batchLead(attempt.id, from);
      leads.set(attempt.id, lead);
      return lead;
    },
  };
}

function subjectIds(subject: Subject): string[] {
  return [
    subject.call?.id,
    subject.task?.id,
    subject.request?.id,
    subject.typed?.id,
    ...subject.typedCalls.map(({ id }) => id),
    ...subject.deliveries.flatMap(({ message, attempts }) => [
      message.id,
      ...attempts.map(({ id }) => id),
    ]),
  ].flatMap((id) => (id === undefined ? [] : [String(id)]));
}

/** Where to begin reading. Everything about a piece of work comes after it was created. */
function firstSeq(source: TraceSource, subject: Subject): number {
  if (subject.call) return source.createdAt(subject.call.id) ?? 0;
  const created =
    subject.task?.data['createdAt'] ??
    fields(subject.request?.data)['openedAt'] ??
    fields(subject.deliveries[0]?.message.data)['createdAt'];
  return typeof created === 'string' ? (source.seqAt(created) ?? 0) : 0;
}

function assemble(
  source: TraceSource,
  subject: Subject,
  evidence: Evidence,
  providers: Providers,
): Trace {
  const { call, task, request, typed } = subject;
  const stages = typed && !call ? typedStages(subject, typed, evidence) : [];
  const announced = subject.deliveries.length > 0;
  if (call)
    stages.push(...callStages(call, evidence), ...handover(source, subject, evidence, providers));
  if (task) stages.push(...taskStages(task, evidence));
  if (request) stages.push(requestOpened(subject));
  if (call && announced) stages.push(...contextStages(call, evidence, providers));
  const marks = readMarks(source, subject);
  for (const delivery of subject.deliveries)
    stages.push(
      ...messageStages(delivery, evidence, { providers, read: marks.has(delivery.message.id) }),
    );
  const read = marks.size > 0;
  if (request) stages.push(requestAnswered(subject));
  const accepted = modelAccepted(stages);
  stages.push(
    ...fetchStages(subject, fetchable(subject), evidence, { source, providers, accepted }),
  );
  return {
    id: subject.id,
    conversationId: conversationId(subject.sessionId),
    name: workName(subject),
    related: relatedIds(subject),
    ...summary(stages),
    stages,
    notes: notes(subject, evidence, read),
    ...pollsOf(subject, evidence),
  };
}

/** The messages whose content was read. A read outcome covers the newest message about it. */
function readMarks(source: TraceSource, { sessionId, call, task, deliveries }: Subject) {
  const isRead = (id: string) => source.isRead(sessionId, id);
  const marks = new Set<string>(
    deliveries.map(({ message }) => message.id).filter((id) => isRead(id)),
  );
  const newest = deliveries.at(-1)?.message.id;
  if (newest && [call?.id, task?.id].some((id) => id !== undefined && isRead(id)))
    marks.add(newest);
  return marks;
}

const modelAccepted = (stages: Stage[]) =>
  stages.some(({ key, status }) => key.endsWith('Accepted') && status === 'confirmed');

function fetchable({ call, task, request, deliveries }: Subject): Set<string> {
  const ids = [call?.id, task?.id, request?.id, ...deliveries.map(({ message }) => message.id)];
  return new Set(ids.filter((id): id is NonNullable<typeof id> => id !== undefined));
}

/** How a direct tool result reaches its model. A late result goes through a message instead. */
function handover(
  source: TraceSource,
  subject: Subject,
  evidence: Evidence,
  providers: Providers,
): Stage[] {
  const call = subject.call!;
  if (call.data.typedMessageId) {
    const typed = source.typed(call.data.typedMessageId);
    return typed ? [replyStage(typed.message, evidence)] : [];
  }
  if (!call.data.scope.startsWith('live:') || call.data.remoteTask) return [];
  // A late result goes as a message. Its direct delivery then only shows what was recorded.
  const otherWay = !subject.task && subject.deliveries.length > 0;
  const sent = resultSent(call, evidence, otherWay);
  if (otherWay) return sent;
  return [
    ...sent,
    ...acceptance(['resultAccepted', 'tool result'], [call.id], evidence, {
      unobservable: providers.withoutReceipts(call.sessionId, call.data.providerGen),
      pending: ['requested', 'running', 'waiting_input'].includes(call.state),
    }),
    ...continuation(source, call, evidence),
  ];
}

/** A weaker sign than acceptance: the model went on in the same delegation after the result. */
function continuation(
  source: TraceSource,
  call: NonNullable<Subject['call']>,
  evidence: Evidence,
): Stage[] {
  const requested = evidence.all('tool.requested', 'id', call.id)[0];
  const stored = evidence.all('tool.succeeded', 'id', call.id)[0];
  const response = askingResponse(call.data.toolRoundId);
  if (!requested || !stored || !response || call.data.deferred) return [];
  const time = source.continuedAfter(call.sessionId, call.data.providerGen, response, {
    requested: requested.seq,
    stored: stored.seq,
  });
  if (!time) return [];
  const detail = 'same delegation, no proof that it used the result';
  return [stage('continued', 'model continued afterwards', 'confirmed', { time, detail })];
}

/** The round ID ends with the response that asked for the tool. */
function askingResponse(round: string | undefined): string | undefined {
  try {
    const [, , response] = JSON.parse(round ?? '[]') as unknown[];
    return typeof response === 'string' ? response : undefined;
  } catch {
    return;
  }
}

function typedStages(subject: Subject, typed: NonNullable<Subject['typed']>, evidence: Evidence) {
  const time = evidence.time('conversation.message', typed.id);
  return [
    stage('typed', 'typed message accepted', 'confirmed', { time, detail: typed.id }),
    ...subject.typedCalls.map((call) =>
      stage(
        'typedCall',
        `called ${String(fields(call.data)['name'])}`,
        call.state === 'succeeded' ? 'confirmed' : call.state === 'running' ? 'open' : 'failed',
        { time: evidence.time('tool.requested', call.id), detail: call.id },
      ),
    ),
    replyStage(typed, evidence),
  ];
}

function requestOpened({ request }: Subject): Stage {
  const opened = fields(request!.data)['openedAt'];
  return stage('opened', 'request opened', 'confirmed', {
    time: typeof opened === 'string' ? opened : undefined,
    detail: request!.id,
  });
}

function requestAnswered({ request }: Subject): Stage {
  const data = fields(request!.data);
  if (data['forward_failed'] === true) return stage('forwarded', 'answer forwarded', 'failed');
  const outcome = fields(data['answer'])['outcome'];
  return answered(typeof outcome === 'string' ? outcome : undefined, request!.state);
}

const outcomes = new Set(['agentFinished', 'finished', 'result', 'reply']);

/**
 * The furthest proof, and the first gap after it. An acceptance by the model is as far as work
 * gets, so a message about it that was queued afterwards does not count as further.
 */
export function summary(stages: Stage[]): Pick<Trace, 'lastProof' | 'firstMissing'> {
  const lastWhere = (match: (entry: Stage) => boolean) =>
    stages.reduce(
      (last, entry, index) => (entry.status === 'confirmed' && match(entry) ? index : last),
      -1,
    );
  const accepted = lastWhere(({ key }) => key.endsWith('Accepted'));
  const proof = accepted < 0 ? lastWhere(() => true) : accepted;
  const gap = ({ settled, status }: Stage) => !settled && status !== 'confirmed';
  // A failure or a missing outcome of the work itself stays the first gap, whatever was
  // delivered about it afterwards.
  const missing = stages.find(
    (entry, index) =>
      gap(entry) && (index > proof || entry.status === 'failed' || outcomes.has(entry.key)),
  );
  return { lastProof: stages[proof] ?? null, firstMissing: missing ?? null };
}

function workName({ call, task, request, typed, deliveries }: Subject): string {
  if (call) return call.data.name;
  if (task) return 'agent task';
  if (request) return 'request';
  if (typed) return 'typed message';
  return fields(deliveries[0]!.message.data)['type'] === 'ask' ? 'question' : 'notice';
}

function relatedIds(subject: Subject): string[] {
  const asked = fields(fields(subject.request?.data)['input'])['taskId'];
  return [
    subject.call?.id,
    subject.task?.id,
    ...subject.deliveries.map(({ message }) => message.id),
    typeof asked === 'string' ? asked : undefined,
  ].filter((id): id is string => id !== undefined && id !== subject.id);
}

function notes(subject: Subject, evidence: Evidence, read: boolean): string[] {
  const root =
    subject.call?.id ??
    subject.task?.id ??
    subject.request?.id ??
    subject.deliveries[0]?.message.id;
  const found: string[] = [];
  if (root && !evidence.history(root).length)
    found.push('Events are deleted after 30 days. Only the stored end state is shown.');
  if (read)
    found.push('Marked read in the inbox. That does not show who read it, or that a model got it.');
  if (subject.deliveries.some(({ attempts }) => attempts.some(({ data }) => data.callId)))
    found.push('Audio playback is recorded per call and is not assigned to this work.');
  return found;
}

function pollsOf({ call }: Subject, evidence: Evidence): Pick<Trace, 'polls'> {
  const polls = call && taskPolls(call, evidence);
  return polls ? { polls } : {};
}
