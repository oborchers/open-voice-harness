import { InputError, parseId } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';
import type {
  CallId,
  RemoteMcpTask,
  RemoteTaskEnd,
  RemoteTaskList,
  RemoteTaskStatus,
  SessionId,
} from '@ovh/core/contracts';

export interface RemoteTaskControl {
  end(id: SessionId, call: CallId): Promise<RemoteTaskEnd>;
}

function status(callId: CallId, task: RemoteMcpTask): RemoteTaskStatus {
  const { server, tool, createdAt, changedAt, lastAnsweredAt } = task;
  return {
    callId,
    server,
    tool,
    state: task.state as RemoteTaskStatus['state'],
    startedAt: createdAt,
    changedAt: changedAt ?? createdAt,
    ...(lastAnsweredAt ? { lastAnsweredAt } : {}),
  };
}

/** The open tasks of other systems in one conversation, and the user's way to end one. */
export function remoteTaskApi(store: Store, folder: string, control?: RemoteTaskControl) {
  return async (request: Request): Promise<Response | undefined> => {
    const match = /^\/v1\/conversations\/([^/]+)\/remote-tasks(?:\/([^/]+)\/cancel)?$/.exec(
      new URL(request.url).pathname,
    );
    if (!match || !control) return;
    const { sessionId } = store.conversations.get(folder, parseId('conv', match[1]!));
    const headers = { 'Cache-Control': 'no-store' };
    if (request.method === 'GET' && !match[2]) {
      const tasks = store.remoteMcp
        .pending(sessionId)
        .map((call) => status(call.id, call.data.remoteTask!));
      return Response.json({ tasks } satisfies RemoteTaskList, { headers });
    }
    if (request.method !== 'POST' || !match[2]) return;
    const call = parseId('call', match[2]);
    if (!store.remoteMcp.read(sessionId, call)?.data.remoteTask)
      throw new InputError('Task not found');
    const { status: ended } = await control.end(sessionId, call);
    return Response.json({ status: ended } satisfies RemoteTaskEnd, { headers });
  };
}
