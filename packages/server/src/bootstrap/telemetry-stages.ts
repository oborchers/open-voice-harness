import type { Event } from '@ovh/core/contracts';

/** One proven step of a piece of work after its request, named after the stages of `ovh trace`. */
export interface Fact {
  /** The record the step is about: a call, task, message or delivery attempt. */
  ref: string;
  name: string;
  stage: string;
  timeMs: number;
  /** What makes the step unique for its record. */
  key: string;
  /** When the step began, from this server's clock. Never a time of another system. */
  startMs?: number;
  /** The span ID that the other system received. */
  spanId?: string;
  failed?: true;
  attributes?: Record<string, string>;
}

type Data = Record<string, unknown>;
export const object = (value: unknown): Data =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};

const identified = /^(call|task|msg|att)_[0-9A-HJKMNP-TV-Z]{26}$/;
export const known = (value: unknown, kind?: string): value is string =>
  typeof value === 'string' && identified.test(value) && (!kind || value.startsWith(`${kind}_`));

const endedRemote = new Set(['completed', 'failed', 'cancelled', 'expired', 'unknown']);
const endedTask = new Set(['completed', 'failed', 'cancelled', 'unknown']);
const failedEnd = new Set(['failed', 'expired']);
const deliveries = new Set(['sent', 'held', 'dropped', 'offered']);
/** A record is written right after the time it names, so a later update names an older one. */
const freshMs = 1000;
const fresh = (at: unknown, time: number) => time - Date.parse(String(at)) < freshMs;

function fact(
  ref: string,
  name: string,
  stage: string,
  timeMs: number,
  extra: Partial<Fact> = {},
): Fact {
  return { ref, name, stage, timeMs, key: name, ...extra };
}

/** Whether a server has, or had, the work of this call as a task of its own. */
export function isRemoteWork(record: unknown): boolean {
  const task = object(object(object(record)['data'])['remoteTask']);
  return typeof task['taskId'] === 'string' || endedRemote.has(String(task['state']));
}

/** A server answered a call with a task handle. That is the receipt, not the end. */
export const receipt = (callId: string, timeMs: number) =>
  fact(callId, 'tool.accepted', 'accepted', timeMs);

function remoteTask(id: string, data: Data, time: number): Fact[] {
  const task = object(data['remoteTask']);
  const state = task['state'];
  if (typeof state !== 'string') return [];
  const external = { attributes: { 'ovh.task.kind': 'external' } };
  const handle = typeof task['taskId'] === 'string';
  // Only the record that took the handle has neither a status check nor a retry yet.
  if (state === 'working')
    return handle && task['polls'] === undefined && task['retries'] === undefined
      ? [receipt(id, time)]
      : [];
  if (state === 'input_required')
    // A server can ask again, so each change counts on its own.
    return handle && fresh(task['changedAt'], time)
      ? [
          fact(id, 'task.input_required', 'waiting', time, {
            ...external,
            key: `task.input_required:${String(task['changedAt'])}`,
          }),
        ]
      : [];
  // An outcome can be known without a handle, when a lost receipt could not be recovered.
  if (!endedRemote.has(state)) return [];
  const failed = failedEnd.has(state) ? { failed: true as const } : {};
  return [fact(id, `task.${state}`, 'finished', time, { ...external, ...failed })];
}

function agentTask(id: string, state: unknown, data: Data, time: number): Fact[] {
  if (typeof state !== 'string') return [];
  const created = Date.parse(String(data['createdAt']));
  const since = Number.isFinite(created) ? { startMs: created } : {};
  const agent = { attributes: { 'ovh.task.kind': 'agent' } };
  const started = data['startState'] === 'confirmed' || Boolean(data['backendSessionId']);
  if (state === 'starting' && !started)
    return [fact(id, 'task.submitted', 'submitted', since.startMs ?? time, agent)];
  if (state === 'running' && started)
    return [fact(id, 'task.running', 'agentStarted', time, agent)];
  if (state === 'waiting_input') return [fact(id, 'task.input_required', 'waiting', time, agent)];
  // A later update of a finished task, such as its delivered notice, ends nothing again.
  if (!endedTask.has(state) || (data['finishedAt'] && !fresh(data['finishedAt'], time))) return [];
  const failed = state === 'failed' ? { failed: true as const } : {};
  return [fact(id, `task.${state}`, 'agentFinished', time, { ...agent, ...since, ...failed })];
}

function message(id: string, state: unknown, data: Data, time: number): Fact[] {
  if (state !== 'queued' || !fresh(data['createdAt'], time)) return [];
  const kind = data['type'] === 'ask' || data['requestId'] ? 'question' : 'notice';
  return [fact(id, 'message.queued', 'queued', time, { attributes: { 'ovh.message.kind': kind } })];
}

function attempt(id: string, state: unknown, data: Data, time: number): Fact[] {
  if (state === 'pending') return [fact(id, 'delivery.attempted', 'announced', time)];
  if (state !== 'interrupted' || !data['interruptionReason']) return [];
  return [fact(id, 'delivery.interrupted', 'announced', time)];
}

function record(event: Data, time: number): Fact[] {
  const { id, state } = event;
  if (!known(id)) return [];
  const data = object(event['data']);
  if (id.startsWith('call_')) return remoteTask(id, data, time);
  if (id.startsWith('task_')) return agentTask(id, state, data, time);
  if (id.startsWith('msg_')) return message(id, state, data, time);
  return attempt(id, state, data, time);
}

/** A model acknowledged context, or the server handed it to the browser page. */
function received(ids: readonly unknown[], name: string, stage: string, time: number): Fact[] {
  return ids
    .filter((id): id is string => known(id, 'call') || known(id, 'att'))
    .map((id) => fact(id, name, stage, time));
}

function toolResult(data: Data, time: number): Fact[] {
  const { resultId, outcome } = data;
  if (!known(resultId, 'call') || typeof outcome !== 'string' || !deliveries.has(outcome))
    return [];
  const failed = outcome === 'dropped' ? { failed: true as const } : {};
  return [fact(resultId, `result.${outcome}`, 'resultSent', time, failed)];
}

function handover({ callId, accepted }: Data, time: number): Fact[] {
  if (!known(callId, 'call')) return [];
  if (accepted === true) return [fact(callId, 'result.handed_over', 'context', time)];
  return [fact(callId, 'result.handoff_failed', 'context', time, { failed: true })];
}

/** A later call returned this content. */
function fetched({ callId, items }: Data, time: number): Fact[] {
  if (!known(callId, 'call') || !Array.isArray(items)) return [];
  return items
    .map((item) => object(item)['id'])
    .filter((id): id is string => known(id) && id !== callId)
    .map((id) =>
      fact(id, 'result.fetched', 'fetched', time, {
        key: `result.fetched:${callId}`,
        attributes: { 'ovh.fetch.operation.id': callId },
      }),
    );
}

const spanIds = /^[0-9a-f]{16}$/;
const transports = new Set(['responded', 'unknown', 'not_sent']);

/** A lost receipt is recovered by sending the call again, which the client records with the polls. */
const sends = (phase: unknown, method: unknown) =>
  phase === 'call' || (phase === 'task' && method === 'tools/call');

/** One request attempt to an MCP server: its start, or what became of it. Polls are no attempts. */
export function dispatchAttempt(event: Event) {
  const data = object(event.data);
  const { callId, reason, delivery, phase, method, spanId } = data;
  const time = Date.parse(event.time);
  if (event.type !== 'mcp.observation' || !sends(phase, method)) return;
  if (!known(callId, 'call') || !Number.isFinite(time)) return;
  const span = typeof spanId === 'string' && spanIds.test(spanId) ? spanId : undefined;
  const id = span ?? callId;
  if (reason === 'dispatch_started') return { id, startedMs: time };
  if (typeof delivery !== 'string' || !transports.has(delivery)) return;
  const failed = delivery === 'responded' ? {} : { failed: true as const };
  const step = fact(callId, 'mcp.dispatch', 'sent', time, {
    key: `mcp.dispatch:${span ?? time}`,
    attributes: { 'ovh.mcp.delivery': delivery },
    ...(span ? { spanId: span } : {}),
    ...failed,
  });
  return { id, step };
}

/** Only committed events with IDs and fixed words cross this boundary, never their texts. */
export function stageFacts(event: Event): Fact[] {
  const time = Date.parse(event.time);
  if (!Number.isFinite(time)) return [];
  const data = object(event.data);
  switch (event.type) {
    case 'record.changed':
      return record(data, time);
    case 'live.injectAck':
      return received([data['id']], 'model.accepted', 'announcementAccepted', time);
    case 'live.injectSent':
      return Array.isArray(data['ids'])
        ? received(data['ids'], 'delivery.handed_to_page', 'announcementAcceptedPage', time)
        : [];
    case 'live.toolResultDelivery':
      return toolResult(data, time);
    case 'live.task_result_context':
      return handover(data, time);
    case 'content.fetched':
      return fetched(data, time);
    default:
      return [];
  }
}
