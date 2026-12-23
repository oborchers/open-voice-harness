import type { RemoteMcpTask } from '@ovh/core/contracts';

const defaultPoll = 1000;
const minPoll = 250;
// An open task is asked again after a sixtieth of its age, so a late answer waits at most 30 seconds.
const ageShare = 60;
const maxAgePoll = 30000;
const retryPoll = 5000;
const maxRetryPoll = 60000;

/** Pause before the next status request. `age` comes from the local clock, never from the server. */
export function pollDelay(interval: number | undefined, age: number): number {
  return Math.max(
    minPoll,
    interval ?? defaultPoll,
    Math.min(maxAgePoll, Math.floor(age / ageShare)),
  );
}

/** Pause after a failed request, doubled with every failure. */
export function retryDelay(failures: number): number {
  return Math.min(maxRetryPoll, retryPoll * 2 ** failures);
}

/** Whether a status reply leaves the saved task as it is, apart from the time of the next poll. */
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
