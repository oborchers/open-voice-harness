import { answerArgs } from '../fixtures/tool-args';
import { createToken } from '@ovh/server';
import { version } from '../../package.json';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import conformance from '../fixtures/mcp-tasks.json';
import { post, rpc } from './mcp-helper';

const extension = conformance.clientCapabilities;
const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);
function setup(auth = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-mcp-server-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  if (auth) writeFileSync(join(home, 'config.toml'), 'config_version=1\n[auth]\nmode="token"\n');
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  return { cwd, home, port: 0 };
}
function launch(options: ReturnType<typeof setup>) {
  const runtime = start(options);
  cleanup.push(() => runtime.close());
  return runtime;
}
const question = { question: 'Which branch?', sender: 'display', idempotency_key: 'ask' };

test('native Tasks ask survives disconnect and restart, returns the spoken answer through tasks/get', async () => {
  const options = setup();
  let runtime = launch(options);
  // The caller loses the first response without learning the task ID.
  const disconnected = await post(runtime.url, 'tools/call', { name: 'ask', arguments: question });
  expect(disconnected.status).toBe(200);
  await disconnected.body?.cancel();
  const durable = runtime.messages.list()[0]!.message.id;
  runtime.close();
  runtime = launch(options);
  const accepted = await rpc(runtime.url, 'tools/call', { name: 'ask', arguments: question });
  expect(accepted.result).toMatchObject(conformance.create);
  const id = accepted.result['taskId'] as string;
  expect(id).toBe(durable);
  expect(id.startsWith('msg_')).toBe(true);
  expect((await rpc(runtime.url, 'tasks/get', { taskId: id })).result).toMatchObject({
    taskId: id,
    ...conformance.poll,
  });
  await runtime.tools.invoke('answer', answerArgs(id, { text: 'Use main' }));
  runtime.close();
  runtime = launch(options);
  const final = (await rpc(runtime.url, 'tasks/get', { taskId: id })).result;
  expect(final).toMatchObject({
    status: 'completed',
    result: {
      resultType: 'complete',
      structuredContent: { details: { answer: { text: 'Use main' } } },
    },
  });
  expect(runtime.messages.list()).toHaveLength(1);
  expect(
    (
      await post(runtime.url, 'tools/call', {
        name: 'ask',
        arguments: { ...question, question: 'Changed' },
      })
    ).status,
  ).toBe(409);
});
test('capability is per request, plain tools return application handles and cancellation stays cooperative', async () => {
  const runtime = launch(setup());
  expect((await rpc(runtime.url, 'server/discover')).result).toMatchObject({
    _meta: { 'io.modelcontextprotocol/serverInfo': { version } },
    supportedVersions: ['2026-07-28'],
    capabilities: extension,
  });
  const task = await rpc(runtime.url, 'tools/call', { name: 'ask', arguments: question });
  const plain = (await rpc(runtime.url, 'tools/call', { name: 'ask', arguments: question }, false))
    .result;
  expect(plain['resultType']).toBe('complete');
  expect(plain).toMatchObject({ structuredContent: { message: { id: task.result['taskId'] } } });
  const id = task.result['taskId'];
  expect((await rpc(runtime.url, 'tasks/cancel', { taskId: id })).result).toEqual({
    resultType: 'complete',
  });
  expect((await rpc(runtime.url, 'tasks/get', { taskId: id })).result['status']).toBe('cancelled');
  expect(
    (
      await rpc(
        runtime.url,
        'tools/call',
        { name: 'messages/get', arguments: { message_id: id } },
        false,
      )
    ).result,
  ).toMatchObject({ structuredContent: { message: { state: 'withdrawn' } } });
});
test('tokens own tasks and idempotency, invalid token and foreign Origin are rejected', async () => {
  const options = setup(true);
  const a = { Authorization: `Bearer ${createToken(options, 'agent:a')}` };
  const b = { Authorization: `Bearer ${createToken(options, 'agent:b')}` };
  const runtime = launch(options);
  expect(
    (await post(runtime.url, 'server/discover', {}, true, { Authorization: 'Bearer invalid' }))
      .status,
  ).toBe(401);
  expect(
    (
      await post(runtime.url, 'server/discover', {}, true, {
        ...a,
        Origin: 'https://foreign.invalid',
      })
    ).status,
  ).toBe(403);
  const task = (await rpc(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, a))
    .result;
  expect(
    (await rpc(runtime.url, 'tasks/get', { taskId: task['taskId'] }, true, b)).error,
  ).toBeDefined();
  expect(
    (await rpc(runtime.url, 'tasks/cancel', { taskId: task['taskId'] }, true, b)).error,
  ).toBeDefined();
  expect(
    (await rpc(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, b)).result[
      'taskId'
    ],
  ).not.toBe(task['taskId']);
});

test('notify returns the stored notice at once, and a retry returns how it stands now', async () => {
  const runtime = launch(setup());
  for (const tasks of [true, false]) {
    const notice = { text: 'Ready', priority: 'silent', idempotency_key: `notice-${tasks}` };
    const params = { name: 'notify', arguments: notice };
    const created = (await rpc(runtime.url, 'tools/call', params, tasks)).result;
    expect(created).toMatchObject({
      resultType: 'complete',
      isError: false,
      structuredContent: { message: { state: 'queued' } },
    });
    expect(created['taskId']).toBeUndefined();
    const id = (created['structuredContent'] as { message: { id: string } }).message.id;
    await runtime.tools.invoke('message_resume', {});
    const attempt = runtime.attention.take('silent')!;
    runtime.attention.settle(attempt.attemptId, { outcome: 'accepted' });
    expect((await rpc(runtime.url, 'tools/call', params, tasks)).result).toMatchObject({
      resultType: 'complete',
      structuredContent: { message: { id, state: 'accepted' } },
    });
  }
  const inactive = (
    await rpc(runtime.url, 'tools/call', {
      name: 'notify',
      arguments: { text: 'Ready', priority: 'pause', only_if_active: true },
    })
  ).result;
  expect(inactive).toMatchObject({ resultType: 'complete', isError: true });
  expect(inactive['taskId']).toBeUndefined();
});

test('the ID of a notice, as held by a client of an older version, reads as a completed task', async () => {
  const runtime = launch(setup());
  const keyed = { priority: 'pause', sender: 'local', key: 'status' };
  const earlier = runtime.messages.notify({ ...keyed, text: 'Old' });
  const notice = runtime.messages.notify({ ...keyed, text: 'Ready' });
  expect(
    (await rpc(runtime.url, 'tasks/get', { taskId: earlier.message.id })).result,
  ).toMatchObject({
    status: 'completed',
    result: { structuredContent: { validity: 'superseded' } },
  });
  const taskId = notice.message.id;
  const get = async () => (await rpc(runtime.url, 'tasks/get', { taskId })).result;
  expect(await get()).toMatchObject({
    status: 'completed',
    result: { structuredContent: { message: { state: 'queued' } } },
  });
  await rpc(runtime.url, 'tasks/cancel', { taskId });
  expect(await get()).toMatchObject({
    status: 'completed',
    result: { structuredContent: { message: { state: 'withdrawn' } } },
  });
});

test('question expiry fails its task, cancellation cannot undo an answer', async () => {
  const runtime = launch(setup());
  const expired = runtime.messages.ask({
    ...question,
    idempotency_key: 'expired',
    expires_in: 0.001,
  });
  await Bun.sleep(5);
  expect(
    (await rpc(runtime.url, 'tasks/get', { taskId: expired.message.id })).result,
  ).toMatchObject({ status: 'failed', error: { code: -32000 } });
  const answered = runtime.messages.ask(question);
  await runtime.tools.invoke('answer', answerArgs(answered.message.id, { text: 'main' }));
  await rpc(runtime.url, 'tasks/cancel', { taskId: answered.message.id });
  expect(
    (await rpc(runtime.url, 'tasks/get', { taskId: answered.message.id })).result['status'],
  ).toBe('completed');
  expect(
    (await rpc(runtime.url, 'tasks/update', { taskId: answered.message.id, inputResponses: {} }))
      .result,
  ).toEqual({ resultType: 'complete' });
});

async function nextEvent(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const chunk = await reader.read();
  const text = new TextDecoder().decode(chunk.value);
  const line = text.split('\n').find((line) => line.startsWith('data: '));
  if (!line) throw new Error('Missing SSE data: ' + text);
  return JSON.parse(line.slice(6)) as {
    jsonrpc: string;
    method: string;
    params: Record<string, unknown>;
  };
}

test('opt-in subscription acknowledges selected tasks then sends terminal output, polling stays available', async () => {
  const runtime = launch(setup());
  const created = runtime.messages.ask(question);
  const id = created.message.id;
  const response = await post(runtime.url, 'subscriptions/listen', {
    notifications: { taskIds: [id] },
  });
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  cleanup.push(() => {
    void reader.cancel();
  });
  expect(await nextEvent(reader)).toEqual({
    jsonrpc: '2.0',
    method: 'notifications/subscriptions/acknowledged',
    params: {
      _meta: { 'io.modelcontextprotocol/subscriptionId': 1 },
      notifications: { taskIds: [id] },
    },
  });
  const other = runtime.messages.ask({ ...question, idempotency_key: 'other' });
  await runtime.messages.answer(other.message.id, 'Other answer');
  await runtime.tools.invoke('answer', answerArgs(id, { text: 'Use main' }));
  const notification = await nextEvent(reader);
  expect(notification).toMatchObject({
    method: 'notifications/tasks',
    params: {
      taskId: id,
      status: 'completed',
      _meta: { 'io.modelcontextprotocol/subscriptionId': 1 },
      result: { structuredContent: { details: { answer: { text: 'Use main' } } } },
    },
  });
  expect(notification.params['lastUpdatedAt']).toBe(runtime.messages.get(id).details.updatedAt);
  expect((await rpc(runtime.url, 'tasks/get', { taskId: id })).result['status']).toBe('completed');
  await reader.cancel();
  expect((await rpc(runtime.url, 'tasks/get', { taskId: id })).result['status']).toBe('completed');
});

test('plain tools share REST idempotency, fallback waiting and withdrawal', async () => {
  const runtime = launch(setup());
  const plain = (
    await rpc(
      runtime.url,
      'tools/call',
      { name: 'notify', arguments: { text: 'Update', priority: 'pause' } },
      false,
      { 'Idempotency-Key': 'key' },
    )
  ).result;
  const view = plain['structuredContent'] as { message: { id: string } };
  const rest = await fetch(runtime.url + 'v1/messages/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: 'Update',
      priority: 'pause',
      sender: 'local',
      idempotency_key: 'key',
    }),
  });
  expect(await rest.json()).toMatchObject({ message: { id: view.message.id } });
  expect(
    (
      await rpc(
        runtime.url,
        'tools/call',
        { name: 'messages/cancel', arguments: { message_id: view.message.id } },
        false,
      )
    ).result,
  ).toMatchObject({ structuredContent: { message: { state: 'withdrawn' } } });
  const wait = await rpc(
    runtime.url,
    'tools/call',
    { name: 'ask', arguments: { ...question, wait_seconds: 0.001 } },
    false,
  );
  expect(wait.result).toMatchObject({
    resultType: 'complete',
    structuredContent: { message: { state: 'queued' } },
  });
  expect(
    (
      await rpc(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, {
        'Idempotency-Key': 'different',
      })
    ).error,
  ).toMatchObject({ code: -32602 });
});

test('routing and extension failures produce protocol errors without creating messages', async () => {
  const runtime = launch(setup());
  const cacheHints = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  expect((await rpc(runtime.url, 'tools/list')).result).toMatchObject(cacheHints);
  expect((await rpc(runtime.url, 'server/discover')).result).toMatchObject(cacheHints);
  expect((await rpc(runtime.url, 'ping')).result).toEqual({ resultType: 'complete' });
  expect((await post(runtime.url, 'unknown')).status).toBe(404);
  expect((await rpc(runtime.url, 'tools/call', { name: 'unknown' })).error).toMatchObject({
    code: -32602,
  });
  expect((await rpc(runtime.url, 'tasks/get', {}, true)).error).toMatchObject({ code: -32602 });
  expect(
    (await rpc(runtime.url, 'tasks/get', { taskId: 'msg_unknown' }, false)).error,
  ).toMatchObject({ code: -32021 });
  const missing = await post(
    runtime.url,
    'subscriptions/listen',
    { notifications: { taskIds: [] } },
    false,
  );
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ id: 1, error: conformance.missingCapability });
  const invalid = await post(runtime.url, 'subscriptions/listen', {
    notifications: { taskIds: [7] },
  });
  expect(await nextEvent(invalid.body!.getReader())).toMatchObject({ error: { code: -32602 } });
  const noOrigin = await fetch(runtime.url + 'mcp');
  expect(noOrigin.status).toBe(405);
  const malformed = await fetch(runtime.url + 'mcp', { method: 'POST', body: 'invalid' });
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });
  const batch = await fetch(runtime.url + 'mcp', { method: 'POST', body: '[]' });
  expect(await batch.json()).toMatchObject({ error: { code: -32600 } });
  for (const headers of [
    { 'Mcp-Method': 'different' },
    { 'MCP-Protocol-Version': '2025-11-25' },
    { 'Mcp-Name': 'wrong' },
  ]) {
    expect(
      (await post(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, headers))
        .status,
    ).toBe(400);
  }
  expect(
    (
      await post(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, {
        'Mcp-Name': '=?base64?YXNr?=',
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await post(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, {
        'Mcp-Name': '=?base64?***?=',
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await post(runtime.url, 'tools/call', { name: 'ask', arguments: question }, true, {
        'Mcp-Name': '=?base64?YXNr',
      })
    ).status,
  ).toBe(400);
  expect(runtime.messages.list()).toHaveLength(1);
});

test('July discovery and version errors use the core framing, without cached capabilities', async () => {
  const runtime = launch(setup());
  const raw = (version: string, capabilities: unknown) =>
    fetch(runtime.url + 'mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': version,
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 8,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': version,
            'io.modelcontextprotocol/clientCapabilities': capabilities,
          },
        },
      }),
    });
  const unsupported = await raw('2099-01-01', {});
  expect(unsupported.status).toBe(400);
  expect(await unsupported.json()).toMatchObject({
    error: { code: -32022, data: { supported: ['2026-07-28'], requested: '2099-01-01' } },
  });
  await rpc(runtime.url, 'server/discover');
  for (const capabilities of [undefined, null, [], 'invalid']) {
    expect(await (await raw('2026-07-28', capabilities)).json()).toMatchObject({
      error: { code: -32602 },
    });
  }
  expect(await (await raw('2026-07-28', {})).json()).toMatchObject({
    result: { resultType: 'complete', supportedVersions: ['2026-07-28'] },
  });
});
