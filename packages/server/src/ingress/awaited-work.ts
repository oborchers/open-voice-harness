import type { Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';

const working = new Set(['queued', 'accepted', 'starting', 'running']);

/**
 * Whether the caller waits for an answer to work started during this call, spoken or typed: an
 * agent task, a remote MCP task or a call moved to the background. A task that another client
 * submitted, work of earlier calls and work that waits for the caller do not count.
 */
export function awaitsAnswer(store: Store, sessionId: SessionId): boolean {
  const since = store.voice.calls.startedAt(sessionId, store.voice.callId(sessionId));
  if (!since) return false;
  if (store.toolCallQueries.awaitsAnswerSince(sessionId, since)) return true;
  const tasks = store.openTasks(sessionId).filter(
    ({ state, data }) =>
      working.has(state) &&
      // Only a task that another client submitted names its requester.
      !data['requester'] &&
      typeof data['createdAt'] === 'string' &&
      data['createdAt'] >= since,
  );
  if (!tasks.length) return false;
  const asking = new Set(store.openRequests(sessionId).map(askedTask));
  return tasks.some(({ id }) => !asking.has(id));
}

/** The task that an open question or approval belongs to. */
function askedTask({ data }: ReturnType<Store['openRequests']>[number]): unknown {
  return (data as { input?: { taskId?: unknown } } | null)?.input?.taskId;
}
