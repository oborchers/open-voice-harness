import { expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import type { RemoteTaskList } from '@ovh/core/contracts';
import { remoteTaskApi } from '../../packages/server/src/ingress/remote-task-api';
import { remoteFixture } from './remote-mcp-fixture';

const request = (path: string, method = 'GET') =>
  new Request(`http://localhost/v1/conversations/${path}`, { method });

function setup() {
  const f = remoteFixture();
  f.tasks.start(f.messages, () => ({ kind: 'image', reference: 'none', mediaType: 'image/png' }));
  const id = f.add(1);
  const conversation = conversationId(f.sessionId);
  const api = remoteTaskApi(f.store, '/test', {
    end: (_session, call) => f.tasks.cancel(call, true),
  });
  const close = () => {
    f.tasks.close();
    f.close();
  };
  return { ...f, id, conversation, api, close };
}

test('the open tasks of a conversation are listed with their times', async () => {
  const f = setup();
  try {
    await f.run(10_000);
    const response = (await f.api(request(`${f.conversation}/remote-tasks`)))!;
    const { tasks } = (await response.json()) as RemoteTaskList;
    expect(tasks).toEqual([
      {
        callId: f.id,
        server: 'fixture',
        tool: 'ask_session',
        state: 'working',
        startedAt: f.state()!.createdAt,
        changedAt: f.state()!.changedAt!,
        lastAnsweredAt: f.state()!.lastAnsweredAt!,
      },
    ]);
  } finally {
    f.close();
  }
});

test('ending a task answers with its outcome only, and an unknown one is refused', async () => {
  const f = setup();
  try {
    f.remote.status = 'cancelled';
    const path = `${f.conversation}/remote-tasks/${f.id}/cancel`;
    const response = (await f.api(request(path, 'POST')))!;
    expect(await response.json()).toEqual({ status: 'cancelled' });
    const missing = `${f.conversation}/remote-tasks/${f.call(2)}/cancel`;
    expect(f.api(request(missing, 'POST'))).rejects.toThrow('Task not found');
    expect(await f.api(request(path))).toBeUndefined();
    expect(await f.api(request(`${f.conversation}/usage`))).toBeUndefined();
  } finally {
    f.close();
  }
});
