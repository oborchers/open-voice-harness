import { conversationId } from '@ovh/core';
import type { Event, SessionId } from '@ovh/core/contracts';
import {
  acceptance,
  answered,
  contextStages,
  fetchStages,
  messageStages,
  type Providers,
} from './trace-delivery';
import { findSubject, type Subject, type TraceSource } from './trace-links';
import { Evidence, fields, stage, type Stage } from './trace-stage';
import { callStages, replyStage, taskStages } from './trace-work';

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
  'conversation.message',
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
  const evidence = new Evidence(source.events(eventTypes, wanted, from));
  return subjects.map((subject) => assemble(source, subject, evidence, providers));
}

function providersOf(source: TraceSource, receiptless: Receiptless): Providers {
  const opened = new Map<SessionId, Event[]>();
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
      return message.originId?.startsWith('task_') ? source.batchLead(attempt.id) : attempt.id;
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
  if (subject.call) return source.requestOf(subject.call.id) ?? 0;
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
  const read = [call?.id, task?.id, ...subject.deliveries.map(({ message }) => message.id)].some(
    (id) => id !== undefined && source.isRead(id),
  );
  for (const delivery of subject.deliveries)
    stages.push(...messageStages(delivery, evidence, { providers, read }));
  if (request) stages.push(requestAnswered(subject));
  stages.push(...fetchStages(subject, fetchable(subject), evidence, modelAccepted(stages)));
  return {
    id: subject.id,
    conversationId: conversationId(subject.sessionId),
    name: workName(subject),
    related: relatedIds(subject),
    ...summary(stages),
    stages,
    notes: notes(subject, evidence, read),
  };
}

const modelAccepted = (stages: Stage[]) =>
  stages.some((entry) => /accepted$|Accepted$/.test(entry.key) && entry.status === 'confirmed');

function fetchable({ call, task, deliveries }: Subject): Set<string> {
  const ids = [call?.id, task?.id, ...deliveries.map(({ message }) => message.id)];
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
    return typed ? [replyStage(typed.message)] : [];
  }
  if (!call.data.scope.startsWith('live:') || call.data.remoteTask) return [];
  if (!subject.task && subject.deliveries.length) return [];
  return acceptance(['resultAccepted', 'tool result'], [call.id], evidence, {
    unobservable: providers.withoutReceipts(call.sessionId, call.data.providerGen),
    pending: ['requested', 'running', 'waiting_input'].includes(call.state),
  });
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
    replyStage(typed),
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

const fetchKeys = new Set(['asked', 'fetched']);

/**
 * The last proof, and the first gap after it. A later call that only names the work is no step
 * forward, so it counts for the headline only when nothing else waits.
 */
function summary(stages: Stage[]): Pick<Trace, 'lastProof' | 'firstMissing'> {
  const path = gapAfterProof(stages.filter(({ key }) => !fetchKeys.has(key)));
  return path.firstMissing ? path : gapAfterProof(stages);
}

function gapAfterProof(stages: Stage[]): Pick<Trace, 'lastProof' | 'firstMissing'> {
  const proof = stages.reduce(
    (last, entry, index) => (entry.status === 'confirmed' ? index : last),
    -1,
  );
  const gap = ({ settled, status }: Stage) => !settled && status !== 'confirmed';
  const missing =
    stages.slice(proof + 1).find(gap) ??
    stages.find((entry) => entry.status === 'failed' && !entry.settled);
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
  if (subject.call) found.push(...polls(subject.call.id, evidence));
  if (read)
    found.push('Marked read in the inbox. That does not show who read it, or that a model got it.');
  if (subject.deliveries.some(({ attempts }) => attempts.some(({ data }) => data.callId)))
    found.push('Audio playback is recorded per call and is not assigned to this work.');
  return found;
}

/** Status polls of a remote task, which the client records when diagnostic context is on. */
function polls(call: string, evidence: Evidence): string[] {
  const answered = evidence.all('mcp.observation', 'callId', call).filter((event) => {
    const { phase, reason } = fields(event.data);
    return phase === 'task' && reason === 'response_received';
  });
  if (!answered.length) return [];
  return [
    `${answered.length} status polls answered, from ${answered[0]!.time} to ${answered.at(-1)!.time}.`,
  ];
}
