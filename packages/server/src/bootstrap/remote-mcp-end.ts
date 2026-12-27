import type { Clock, JsonValue, RemoteMcpTask, Scheduler } from '@ovh/core/contracts';
import type { McpClient } from '@ovh/tools';
import { hasUnknownOutcome } from '../ingress/mcp-task';

const requestTimeout = 10000;
// A cancellation is cooperative, so the server may confirm it a moment after it took the request.
const confirmPauses = [0, 1000, 4000];

export type TaskPollResponse = Awaited<ReturnType<McpClient['getTask']>>;
export type PollResult = Extract<TaskPollResponse, { status: 'ok' }>['task'];
/** What a request to end a task answers. A type alias, so that it counts as JSON. */
export type TaskEnd = {
  status: TaskOutcome['state'] | 'expired' | 'unavailable';
  reason?: string;
  taskId?: string;
};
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

type CancelClient = Pick<McpClient, 'cancelTask' | 'getTask' | 'redact'>;
export interface CancelPorts {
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
async function requestCancel(client: CancelClient, taskId: string, ports: CancelPorts) {
  return bounded(ports.signal, (signal) => client.cancelTask(taskId, signal, ports.scope));
}

/**
 * Asks for the outcome after a cancel request. Only the server's status proves a cancellation,
 * and a task that ended before the request keeps its own outcome.
 */
async function confirmedOutcome(
  client: CancelClient,
  taskId: string,
  accepted: boolean,
  ports: CancelPorts,
): Promise<TaskOutcome | undefined> {
  for (const ms of accepted ? confirmPauses : confirmPauses.slice(0, 1)) {
    if (ms) await pause(ports.scheduler, ms);
    ports.signal.throwIfAborted();
    const response = await bounded(ports.signal, (signal) =>
      client.getTask(taskId, signal, ports.scope),
    );
    if (response === 'unavailable' || response.status !== 'ok') continue;
    const outcome = taskOutcome(response.task, client.redact.bind(client));
    if (outcome) return outcome;
  }
}

/** How a cancel request went. Only a rejection says that the server did not take it. */
const unconfirmedReasons = {
  ok: 'Cancellation was requested and not confirmed',
  rejected: 'Ended here. The server rejected the cancel request',
  invalid: 'Ended here. Whether the server took the cancel request is unknown',
  unavailable: 'Ended here. Whether the server took the cancel request is unknown',
  'needs auth': 'Ended here. The server asks for a sign-in before a cancel request',
  unsent: 'Ended here. The cancel request could not be sent',
  dispatching: 'Ended before the server acknowledged the request',
};

/** The task whose end nobody can confirm. */
function unconfirmed(sent: keyof typeof unconfirmedReasons): TaskOutcome {
  return { state: 'unknown', result: { reason: unconfirmedReasons[sent] } };
}

/**
 * Sends the cancel request and finds out how the task ended. A model's request that the server
 * does not take leaves the task open.
 */
export async function cancelTask(
  task: RemoteMcpTask,
  client: (CancelClient & Pick<McpClient, 'taskAccount' | 'taskEndpoint'>) | undefined,
  byUser: boolean,
  ports: CancelPorts,
): Promise<{ refused: TaskEnd } | { outcome: TaskOutcome }> {
  const usable =
    client?.taskAccount() === task.account && client.taskEndpoint() === task.endpoint
      ? client
      : undefined;
  if (!task.taskId || !usable) {
    if (byUser) return { outcome: unconfirmed(task.taskId ? 'unsent' : 'dispatching') };
    return { refused: { status: 'unavailable', reason: 'MCP task account is unavailable' } };
  }
  const status = await requestCancel(usable, task.taskId, ports);
  ports.signal.throwIfAborted();
  const accepted = status === 'ok';
  if (!accepted && !byUser)
    return { refused: { status: 'failed', reason: `MCP task cancellation ${status}` } };
  const outcome = await confirmedOutcome(usable, task.taskId, accepted, ports);
  ports.signal.throwIfAborted();
  return { outcome: outcome ?? unconfirmed(status) };
}
