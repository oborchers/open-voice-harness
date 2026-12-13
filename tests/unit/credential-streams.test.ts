import { AgentTasks, effectiveConfig } from '@ovh/core';
import { agentJobs } from '../../packages/server/src/bootstrap/agent-jobs';
import { expect, test } from 'bun:test';
import { allowedMcpTool } from '../../packages/server/src/ingress/access';
import { requireCurrent } from '../../packages/server/src/ingress/mcp-jobs';
import { MessageMcp } from '../../packages/server/src/ingress/mcp';
import { messageApi } from '../../packages/server/src/ingress/message-api';
import { watchToken } from '../../packages/server/src/platform/runtime';
import { messagesFixture } from './messages-fixture';

const request = (path: string, body: object) =>
  new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) });
const ping = () => request('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' });

test('MCP rejects a missing access context before dispatch', async () => {
  const f = messagesFixture();
  const mcp = new MessageMcp(f.messages, () => {
    throw new Error('Uncredentialed request reached the transport');
  });
  try {
    expect(allowedMcpTool('notify', undefined)).toBe(false);
    expect(() => requireCurrent(undefined)).toThrow('Credential expired or revoked');
    expect((await mcp.handle(ping(), 'fixture', undefined)).status).toBe(401);
  } finally {
    mcp.close();
    f.close();
  }
});

test('MCP rejects a credential before dispatch if its watcher expires during registration', async () => {
  const f = messagesFixture();
  let handlings = 0;
  let closed = 0;
  let unwatched = 0;
  const mcp = new MessageMcp(f.messages, () => ({
    onmessage: undefined,
    send: () => Promise.resolve(),
    handleRequest: () => {
      handlings++;
      return Promise.resolve(new Response());
    },
    close: () => {
      closed++;
      return Promise.resolve();
    },
  }));
  try {
    const context = {
      owner: 'fixture',
      submit: false,
      valid: () => true,
      watch(expired: () => void) {
        expired();
        return () => {
          unwatched++;
        };
      },
    };
    expect((await mcp.handle(ping(), 'fixture', { ...context, valid: () => false })).status).toBe(
      401,
    );
    expect((await mcp.handle(ping(), 'fixture', context)).status).toBe(401);
    expect(handlings).toBe(0);
    expect(closed).toBe(1);
    expect(unwatched).toBe(1);
  } finally {
    mcp.close();
    f.close();
  }
});

test('MCP drops transport data returned after revocation and closes the subscription', async () => {
  const f = messagesFixture();
  let valid = true;
  let fromTransport!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      fromTransport = controller;
    },
  });
  const transport = {
    onmessage: undefined as (() => void) | undefined,
    send: () => Promise.resolve(),
    handleRequest() {
      transport.onmessage?.();
      return Promise.resolve(
        new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
      );
    },
    close: () => Promise.resolve(),
  };
  const mcp = new MessageMcp(f.messages, () => transport);
  try {
    const response = await mcp.handle(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: { 'Mcp-Method': 'subscriptions/listen', 'MCP-Protocol-Version': '2026-07-28' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'subscriptions/listen',
          params: {
            notifications: { taskIds: [] },
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientCapabilities': {
                extensions: { 'io.modelcontextprotocol/tasks': {} },
              },
            },
          },
        }),
      }),
      'fixture',
      { owner: 'fixture', submit: false, valid: () => valid },
    );
    const reader = response.body!.getReader();
    const pending = reader.read();
    valid = false;
    fromTransport.enqueue(new TextEncoder().encode('queued'));
    expect((await pending).done).toBe(true);
  } finally {
    mcp.close();
    f.close();
  }
});

test('revoking a REST waiter closes the response and preserves the accepted question', async () => {
  const f = messagesFixture();
  let valid = true;
  const watched = Promise.withResolvers<() => void>();
  const context = {
    valid: () => valid,
    watch(expired: () => void) {
      watched.resolve(expired);
      return () => {};
    },
  };
  try {
    const pending = messageApi(
      request('/v1/messages/ask', {
        question: 'Choose a name',
        sender: 'fixture',
        idempotency_key: 'waiting',
        wait_seconds: 25,
      }),
      f.messages,
      'fixture',
      context,
    );
    const notify = await watched.promise;
    valid = false;
    notify();
    expect((await pending).status).toBe(401);
    expect(f.messages.list()).toHaveLength(1);
    expect(
      (
        await messageApi(
          request('/v1/messages/notify', {
            text: 'Late arrival',
            sender: 'fixture',
            priority: 'silent',
          }),
          f.messages,
          'fixture',
          context,
        )
      ).status,
    ).toBe(401);
    expect(f.messages.list()).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('a local token watcher checks an idle connection and reports an invalid credential once', async () => {
  let checks = 0;
  const expired = Promise.withResolvers<void>();
  const cancel = watchToken(() => ++checks < 3, expired.resolve);
  await expired.promise;
  expect(checks).toBe(3);
  cancel();
  const invalid = Promise.withResolvers<void>();
  watchToken(() => false, invalid.resolve)();
  await invalid.promise;
});

test('revocation while a job is awaiting authorization prevents starting the task', async () => {
  const f = messagesFixture();
  const agents = new AgentTasks({ ...f, startFailure: '' });
  const began = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<{ allowed: boolean; reason: string }>();
  const profile = effectiveConfig([], false).values.profile;
  profile.agents = { worker: { backend: 'acp' } };
  profile.agent_jobs = { agents: ['worker'] };
  const jobs = agentJobs({
    store: f.store,
    folder: '/test',
    profile,
    current: () => f.sessionId,
    use: (_id, run) =>
      run({
        agentControl: { agents, messages: f.messages },
        tools: { definitions: () => [{ name: 'agent_submit' }] },
        services: {
          beforeAgentOperation() {
            began.resolve();
            return gate.promise;
          },
        },
      }),
  });
  let valid = true;
  try {
    const submitted = jobs.submit(
      { agent: 'worker', prompt: 'A new task', idempotency_key: 'job' },
      'fixture',
      { owner: 'fixture', submit: true, valid: () => valid },
    );
    await began.promise;
    valid = false;
    gate.resolve({ allowed: true, reason: '' });
    expect(await submitted.catch((error: unknown) => error)).toMatchObject({ status: 401 });
    expect(f.store.snapshot(f.sessionId).tasks).toEqual([]);
  } finally {
    agents.close();
    f.close();
  }
});
