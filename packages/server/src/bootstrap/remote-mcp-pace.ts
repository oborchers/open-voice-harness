import type { McpTaskReceipt, RemoteMcpTask } from '@ovh/core/contracts';
import { deadline } from './remote-mcp-views';

const defaultPoll = 1000;
const minPoll = 250;
// A caller waits for the answer, and shortly after a change one is expected. It then waits at most
// a sixtieth of the time without a change, and thirty seconds.
const quickPhase = 2 * 60 * 1000;
const quickShare = 60;
const maxQuickPoll = 30000;
// Without a call an older task waits at most a tenth of that time, and five minutes.
const quietShare = 10;
const maxQuietPoll = 5 * 60 * 1000;
const retryPoll = 5000;
const maxRetryPoll = 60000;
const longPollInterval = 15 * 60 * 1000;
const restartSpread = 2000;

/** When the next request is due. Without a handle, never after the recovery window. */
function nextTime(
  task: Pick<RemoteMcpTask, 'createdAt' | 'taskId'>,
  delay: number,
  now: number,
): string {
  const firstDayEnd = deadline(task.createdAt);
  if (!task.taskId) return new Date(Math.min(now + delay, firstDayEnd)).toISOString();
  const interval = now >= firstDayEnd ? Math.max(delay, longPollInterval) : delay;
  return new Date(now + interval).toISOString();
}

/** How long the task has not changed. Older records only know when they began. */
function quietTime(task: Pick<RemoteMcpTask, 'changedAt' | 'createdAt'>, now: number): number {
  return Math.max(0, now - Date.parse(task.changedAt ?? task.createdAt));
}

/**
 * Pause before the next status request. The interval of the server is the lower bound.
 * `quiet` comes from the local clock, never from the server.
 */
function pollDelay(interval: number | undefined, quiet: number, inCall: boolean): number {
  const share =
    inCall || quiet < quickPhase
      ? Math.min(maxQuickPoll, Math.floor(quiet / quickShare))
      : Math.min(maxQuietPoll, Math.floor(quiet / quietShare));
  return Math.max(minPoll, interval ?? defaultPoll, share);
}

/** Pause after a failed request, doubled with every failure. */
function retryDelay(failures: number): number {
  return Math.min(maxRetryPoll, retryPoll * 2 ** failures);
}

/** The task after a failed request, with the time of the next attempt. */
export function nextRetry(
  task: RemoteMcpTask,
  waitingForAuth: boolean,
  at: string,
  inCall: boolean,
): RemoteMcpTask {
  const now = Date.parse(at);
  const count = task.retries ?? 0;
  const data = { ...task };
  delete data.waitingForAuth;
  // A server that stays away is asked no more often than one that reports no change.
  const delay = task.taskId
    ? Math.max(retryDelay(count), pollDelay(task.pollIntervalMs, quietTime(task, now), inCall))
    : retryDelay(count);
  return {
    ...data,
    retries: count + 1,
    nextPollAt: nextTime(task, delay, now),
    ...(waitingForAuth ? { waitingForAuth: true } : {}),
  };
}

/** The time of the next check and what the reply says about the task's retention. */
export function nextPoll(
  receipt: McpTaskReceipt,
  task: Pick<RemoteMcpTask, 'createdAt' | 'changedAt'>,
  at: string,
  inCall: boolean,
) {
  const now = Date.parse(at);
  const { pollIntervalMs } = receipt;
  // Keep the advertised retention time in the journal. Status comes from the server.
  const expiry = receipt.ttlMs === null ? null : Date.parse(receipt.createdAt) + receipt.ttlMs;
  return {
    nextPollAt: nextTime(
      { createdAt: task.createdAt, taskId: receipt.taskId },
      pollDelay(pollIntervalMs, quietTime(task, now), inCall),
      now,
    ),
    expiresAt: expiry === null ? null : new Date(expiry).toISOString(),
    ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }),
  };
}

/** Spreads the checks that are due at a start, so that they do not all leave at once. */
export function restartDelay(callId: string): number {
  let hash = 0;
  for (const letter of callId) hash = (hash * 31 + letter.charCodeAt(0)) % 1_000_003;
  return hash % restartSpread;
}

/** Whether a status reply leaves the task as it is, apart from the bookkeeping of the checks. */
export function sameTask(
  saved: RemoteMcpTask,
  reply: Pick<RemoteMcpTask, 'state' | 'account' | 'expiresAt'>,
): boolean {
  return (
    saved.state === reply.state &&
    saved.account === reply.account &&
    saved.expiresAt === reply.expiresAt &&
    !saved.retries &&
    !saved.waitingForAuth
  );
}
