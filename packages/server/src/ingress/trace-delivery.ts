import type { Attempt, MessageData, SessionId } from '@ovh/core/contracts';
import { fields, stage, type Evidence, type Stage } from './trace-stage';
import type { Delivery, Subject } from './trace-links';

/** What is known about the provider connections of a conversation. */
export interface Providers {
  /** This connection's adapter reports no acceptance, so the server cannot learn it. */
  withoutReceipts(session: SessionId, providerGen: number | undefined): boolean;
  /** The ID under which the model received this attempt. */
  envelope(attempt: Attempt, message: MessageData): string;
}

/** Acceptance by the model of one piece of context, when it was handed over at all. */
export function acceptance(
  [key, what]: readonly [string, string],
  ids: readonly string[],
  evidence: Evidence,
  { unobservable, pending, detail }: { unobservable: boolean; pending: boolean; detail?: string },
): Stage[] {
  const note = detail ? { detail } : {};
  const acknowledged = ids.map((id) => evidence.acknowledged(id)).find(Boolean);
  if (acknowledged)
    return [
      stage(key, `${what} accepted by the model`, 'confirmed', { time: acknowledged, ...note }),
    ];
  const sent = ids.map((id) => evidence.sent(id)).find(Boolean);
  const handed = sent
    ? [stage(`${key}Page`, `${what} handed to the browser page`, 'confirmed', { time: sent })]
    : [];
  if (sent || unobservable)
    return [...handed, stage(key, `${what} accepted by the model`, 'not observable', note)];
  return [stage(key, `${what} accepted by the model`, pending ? 'open' : 'no evidence', note)];
}

/**
 * Where the real result of a call went, from the adapter's own record. Placeholders and
 * approval receipts carry other result IDs. No outcome says that the model took it.
 */
export function resultSent(
  call: NonNullable<Subject['call']>,
  evidence: Evidence,
  otherWay: boolean,
): Stage[] {
  const records = evidence.all('live.toolResultDelivery', 'resultId', call.id);
  const label = 'tool result sent to the model';
  const sent = records.find((event) => fields(event.data)['outcome'] === 'sent');
  if (sent) return [stage('resultSent', label, 'confirmed', { time: sent.time })];
  const last = records.at(-1);
  // A late result goes as a message, which has its own stages.
  if (!last) return otherWay ? [] : [stage('resultSent', label, unsent(call))];
  const outcome = fields(last.data)['outcome'];
  if (outcome === 'dropped')
    return [
      stage('resultSent', label, 'failed', {
        time: last.time,
        detail: 'dropped',
        settled: otherWay,
      }),
    ];
  const detail = outcome === 'offered' ? 'offered to the page' : String(outcome);
  return [stage('resultSent', label, 'open', { time: last.time, detail, settled: otherWay })];
}

const unsent = (call: NonNullable<Subject['call']>): 'open' | 'no evidence' =>
  ['requested', 'running', 'waiting_input'].includes(call.state) ? 'open' : 'no evidence';

/** The silent context of a finished remote task, which a running call gets at once. */
export function contextStages(
  call: NonNullable<Subject['call']>,
  evidence: Evidence,
  providers: Providers,
): Stage[] {
  const offers = evidence.all('live.task_result_context', 'callId', call.id);
  if (!offers.length) return [];
  const handed = offers.find((event) => fields(event.data)['accepted'] === true);
  const label = 'result handed to the voice session';
  if (!handed) return [stage('context', label, 'failed', { time: offers.at(-1)!.time })];
  const providerGen = handed.providerGen;
  return [
    stage('context', label, 'confirmed', { time: handed.time, detail: 'local handoff only' }),
    ...acceptance(['contextAccepted', 'result'], [call.id], evidence, {
      unobservable: providers.withoutReceipts(call.sessionId, providerGen),
      pending: false,
    }),
  ];
}

/** One stored message: queued, announced, accepted and, for a question, answered. */
export function messageStages(
  { message, attempts }: Delivery,
  evidence: Evidence,
  { providers, read }: { providers: Providers; read: boolean },
): Stage[] {
  const data = message.data as unknown as MessageData;
  const kind = data.type === 'ask' || data.requestId ? 'question' : 'notice';
  const stages = [
    stage('queued', `${kind} queued`, 'confirmed', { time: data.createdAt, detail: message.id }),
  ];
  const last = attempts.at(-1);
  const label = `${kind} handed to the voice session`;
  if (!last) stages.push(unannounced(label, message.state, data, read));
  else {
    const attempt = last.data;
    const count = attempts.length > 1 ? `, attempt ${attempts.length}` : '';
    stages.push(
      stage('announced', label, 'confirmed', {
        time: attempt.createdAt,
        detail: `${last.id}${count}`,
      }),
      ...acceptance(
        ['announcementAccepted', kind],
        attempts.map((entry) => providers.envelope(entry, data)),
        evidence,
        {
          unobservable: providers.withoutReceipts(message.sessionId, attempt.providerGen),
          pending: last.state === 'pending',
          ...(attempt.interruptionReason
            ? { detail: `interrupted: ${attempt.interruptionReason}` }
            : {}),
        },
      ),
    );
  }
  if (data.type === 'ask') stages.push(answered(data.answer?.outcome, message.state));
  return stages;
}

function unannounced(label: string, state: string, data: MessageData, read: boolean): Stage {
  if (state === 'queued' && !data.callEnded)
    return stage('announced', label, 'open', {
      detail: read ? 'queued, already read, so nothing waits' : 'still queued',
      settled: read,
    });
  const detail = data.callEnded ? 'the call ended' : state;
  return stage('announced', label, 'no evidence', {
    detail,
    settled: read || state === 'answered',
  });
}

export function answered(outcome: string | undefined, state: string): Stage {
  const label = 'answered';
  if (outcome === 'answered' || outcome === 'declined')
    return stage('answered', label, 'confirmed', { detail: outcome });
  if (outcome === 'timeout' || state === 'expired' || state === 'withdrawn')
    return stage('answered', label, 'failed', { detail: outcome ?? state });
  return stage('answered', label, 'open');
}

/** Later tool calls that named this work as an argument. Naming it proves only the attempt. */
export function fetchStages(
  subject: Subject,
  ids: ReadonlySet<string>,
  evidence: Evidence,
  accepted: boolean,
): Stage[] {
  const asked = evidence.requests().filter((event) => {
    const data = fields(event.data);
    return data['id'] !== subject.call?.id && names(data['input'], ids);
  });
  const last = asked.at(-1);
  if (!last) return [];
  const data = fields(last.data);
  const elsewhere = last.sessionId === subject.sessionId ? '' : ' in another conversation';
  const count = asked.length > 1 ? `, ${asked.length} calls` : '';
  return [
    stage('asked', `named by a later ${String(data['name'])} call`, 'confirmed', {
      time: last.time,
      detail: `${String(data['id'])}${elsewhere}${count}`,
    }),
    stage('fetched', 'what it returned reached the model', 'no evidence', { settled: accepted }),
  ];
}

function names(value: unknown, ids: ReadonlySet<string>): boolean {
  if (typeof value === 'string') return ids.has(value);
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some((entry) => names(entry, ids));
}
