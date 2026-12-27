import type { Call, Event, ToolCallData } from '@ovh/core/contracts';
import { acceptance, resultSent, type Providers } from './trace-delivery';
import type { Subject, TraceSource } from './trace-links';
import { fields, stage, type Evidence, type Stage } from './trace-stage';
import { replyStage } from './trace-work';

interface Fetch {
  event: Event;
  callId: string;
  path: string;
  revision: number;
}

/** The recorded reads that put one of these IDs into the result of another tool call. */
export function fetchesOf(events: readonly Event[], ids: ReadonlySet<string>): Fetch[] {
  return events.flatMap((event) => {
    const { callId, items } = fields(event.data);
    if (typeof callId !== 'string' || !Array.isArray(items)) return [];
    const item = items.map(fields).find(({ id }) => typeof id === 'string' && ids.has(id));
    if (!item) return [];
    const { path, revision } = item;
    return [{ event, callId, path: String(path), revision: Number(revision) }];
  });
}

/** Later reads of this work: what was recorded as returned, or else only that a call named it. */
export function fetchStages(
  subject: Subject,
  ids: ReadonlySet<string>,
  evidence: Evidence,
  { source, providers, accepted }: { source: TraceSource; providers: Providers; accepted: boolean },
): Stage[] {
  const reads = fetchesOf(evidence.type('content.fetched'), ids).filter(
    ({ callId }) => callId !== subject.call?.id,
  );
  const last = reads.at(-1);
  if (!last) return askedStages(subject, ids, evidence, { source, accepted });
  const call = source.record(last.callId) as (Call & { data: ToolCallData }) | undefined;
  const count = reads.length > 1 ? `, ${reads.length} reads` : '';
  const version = last.revision ? `, version ${last.revision}` : '';
  const stages = [
    stage('fetched', `returned by a ${call?.data.name ?? 'later'} call`, 'confirmed', {
      time: last.event.time,
      detail: `${last.callId}, ${last.path}${version}${elsewhere(last.event, subject)}${count}`,
    }),
    ...(call ? delivery(source, call, evidence, providers) : []),
  ];
  return accepted ? stages.map((entry) => ({ ...entry, settled: true as const })) : stages;
}

const elsewhere = (event: Event, subject: Subject) =>
  event.sessionId === subject.sessionId ? '' : ' in another conversation';

/** Whether the result of the reading call reached its model. */
function delivery(
  source: TraceSource,
  call: Call & { data: ToolCallData },
  evidence: Evidence,
  providers: Providers,
): Stage[] {
  if (call.data.typedMessageId) {
    const typed = source.typed(call.data.typedMessageId);
    if (!typed) return [];
    const reply = replyStage(typed.message, evidence);
    return [{ ...reply, key: 'fetchedReply', label: 'text reply after that read completed' }];
  }
  if (!call.data.scope.startsWith('live:')) return [];
  return [
    ...resultSent(call, evidence, false).map((entry) => ({
      ...entry,
      key: 'fetchedSent',
      label: 'result of that call sent to the model',
    })),
    ...acceptance(['fetchedAccepted', 'result of that call'], [call.id], evidence, {
      unobservable: providers.withoutReceipts(call.sessionId, call.data.providerGen),
      pending: false,
    }),
  ];
}

/** Without a record of the read, naming the work proves only the attempt. */
function askedStages(
  subject: Subject,
  ids: ReadonlySet<string>,
  evidence: Evidence,
  { source, accepted }: { source: TraceSource; accepted: boolean },
): Stage[] {
  const asked = evidence.requests().filter((event) => {
    const data = fields(event.data);
    return data['id'] !== subject.call?.id && names(data['input'], ids);
  });
  const last = asked.at(-1);
  if (!last) return [];
  const data = fields(last.data);
  const count = asked.length > 1 ? `, ${asked.length} calls` : '';
  const state = source.record(String(data['id']))?.state;
  const failed = state !== undefined && ['failed', 'denied', 'cancelled'].includes(state);
  return [
    stage('asked', `named by a later ${String(data['name'])} call`, 'confirmed', {
      time: last.time,
      detail: `${String(data['id'])}${elsewhere(last, subject)}${count}`,
    }),
    stage('fetched', 'what it returned reached the model', failed ? 'failed' : 'no evidence', {
      settled: accepted,
      ...(failed ? { detail: `the call ${state}` } : {}),
    }),
  ];
}

function names(value: unknown, ids: ReadonlySet<string>): boolean {
  if (typeof value === 'string') return ids.has(value);
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some((entry) => names(entry, ids));
}
