import type { Clock, JsonValue, RemoteMcpTask, Scheduler } from '@ovh/core/contracts';
import type { McpClient } from '@ovh/tools';
import { hasUnknownOutcome } from '../ingress/mcp-task';

const requestTimeout = 10000;
// A cancellation is cooperative, so the server may confirm it a moment after it took the request.
const confirmPauses = [0, 1000, 4000];

export type TaskPollResponse = Awaited<ReturnType<McpClient['getTask']>>;
export type PollResult = Extract<TaskPollResponse, { status: 'ok' }>['task'];
export interface TaskOutcome {
  state: 'completed' | 'failed' | 'cancelled' | 'unknown';
  result?: JsonValue;
}

/** The final outcome that a status reply reports. Undefined while the task is open. */
export function taskOutcome(
  reply: PollResult,
  redact: McpClient['redact'],
): TaskOutcome | undefined {
  if (reply.status === 'completed') return { state: reply.status, result: redact(reply.result) };
  if (reply.status === 'failed') {
    const state = hasUnknownOutcome(reply.error) ? 'unknown' : 'failed';
    return { state, result: redact(reply.error) };
  }
  if (reply.status !== 'cancelled') return;
  const { statusMessage } = reply;
  return {
    state: reply.status,
    ...(statusMessage ? { result: redact({ message: statusMessage }) } : {}),
  };
}

export interface CancelPorts {
  client: Pick<McpClient, 'cancelTask' | 'getTask' | 'redact'>;
  clock: Clock;
  scheduler: Scheduler;
  signal: AbortSignal;
  scope: { callId: string; conversationId: string };
}

async function bounded<T>(
  signal: AbortSignal,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T | 'unavailable'> {
  try {
    return await request(AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]));
  } catch (error) {
    if (signal.aborted) throw error;
    return 'unavailable';
  }
}

function pause(scheduler: Scheduler, ms: number): Promise<void> {
  return new Promise((resolve) => void scheduler.after(ms, resolve));
}

/** Sends the cancel request and says whether the server took it. */
export async function requestCancel(taskId: string, ports: CancelPorts) {
  return bounded(ports.signal, (signal) => ports.client.cancelTask(taskId, signal, ports.scope));
}

/**
 * Asks for the outcome after a cancel request. Only the server's status proves a cancellation,
 * and a task that ended before the request keeps its own outcome.
 */
export async function confirmedOutcome(
  taskId: string,
  accepted: boolean,
  ports: CancelPorts,
): Promise<TaskOutcome | undefined> {
  for (const ms of accepted ? confirmPauses : confirmPauses.slice(0, 1)) {
    if (ms) await pause(ports.scheduler, ms);
    ports.signal.throwIfAborted();
    const response = await bounded(ports.signal, (signal) =>
      ports.client.getTask(taskId, signal, ports.scope),
    );
    if (response === 'unavailable' || response.status !== 'ok') continue;
    const outcome = taskOutcome(response.task, ports.client.redact.bind(ports.client));
    if (outcome) return outcome;
  }
}

/** The task whose end nobody can confirm. */
export function unconfirmed(task: Pick<RemoteMcpTask, 'taskId'>, accepted: boolean): TaskOutcome {
  const reason = !task.taskId
    ? 'Ended before the server acknowledged the request'
    : accepted
      ? 'Cancellation was requested and not confirmed'
      : 'Ended here. The server did not take the cancel request';
  return { state: 'unknown', result: { reason } };
}
