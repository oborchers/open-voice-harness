import { grantFixtureMessages } from '../fixtures/message-access';
import { afterEach, expect, test } from 'bun:test';
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { createToken, listTokens, rotateToken, start } from '@ovh/server';
import { taskText } from '@ovh/core';
import type { CodingAgentTokenResult, TaskId } from '@ovh/core/contracts';
import { post, rpc } from './mcp-helper';
import { waitAgentTask } from './agent-wait';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);
function fixture(
  idle = false,
  queueLimit = 20,
  hook = '',
  peer = 'acp-pool-peer.mjs',
  mode = 'ask',
  authMode = 'token',
) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-jobs-'))),
    home = join(cwd, 'home');
  mkdirSync(home);
  const log = join(cwd, 'processes');
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="${authMode}"
[profile]
agent_process_limit=1
[profile.live]
adapter="fake"
[profile.agent_jobs]
agents=["worker"]
require_idle_voice=${idle}
[profile.recovery]
bufferSeconds=0
briefAfterSeconds=0
graceSeconds=0.05
[profile.approvals]
mode="${mode}"
[profile.strings]
agent_job_received="{sender} hat einen Auftrag geschickt."
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/' + peer), log])}
maxConcurrentTasks=1
queueLimit=${queueLimit}
`,
  );
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  const options = { cwd, home, port: 0 };
  const a = { Authorization: `Bearer ${createToken(options, 'codex', true)}` };
  const same = { Authorization: `Bearer ${createToken(options, 'codex', true)}` };
  const old = { Authorization: `Bearer ${createToken(options, 'codex')}` };
  if (hook)
    writeFileSync(
      join(home, 'hooks.toml'),
      `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify(['-e', hook])}`,
    );
  const app = start(options);
  cleanup.push(() => app.close());
  const call = (name: string, args: object, tasks = false, headers = a) =>
    rpc(app.url, 'tools/call', { name, arguments: args }, tasks, headers);
  const submit = async (key: string, tasks = false) => {
    const response = await call(
      'agent_submit',
      { agent: 'worker', prompt: key, idempotency_key: key },
      tasks,
    );
    expect(response.error).toBeUndefined();
    return (
      tasks
        ? response.result['taskId']
        : (response.result['structuredContent'] as { taskId: string }).taskId
    ) as string;
  };
  const processes = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { type: string })
          .filter((line) => line.type === 'process').length
      : 0;
  return { app, options, call, submit, processes, a, same, old };
}

test('external submissions share voice capacity, return immediately, queue FIFO and expose only one owned result', async () => {
  const f = fixture();
  const voice = f.app.agents.submit('worker', taskText('Voice task, no transcript'), 'voice');
  await waitAgentTask(f.app.store, voice.taskId, 'waiting_input');
  const id = await f.submit('external');
  const task = f.app.store.record(id)!;
  await waitAgentTask(f.app.store, task.id as typeof voice.taskId, 'queued');
  const second = await f.submit('second');
  expect(f.processes()).toBe(1);
  expect((await f.call('agent_status', { task_id: id })).result).toMatchObject({
    structuredContent: { taskId: id, state: 'queued', contentKind: 'external' },
  });
  expect(
    f.app.messages
      .list()
      .some((view) => view.details.text === 'codex hat einen Auftrag geschickt.'),
  ).toBe(true);
  expect((await f.call('agent_result', { task_id: id }, false, f.same)).error).toBeDefined();
  expect((await f.call('agent_cancel', { task_id: id }, false, f.old)).error).toBeDefined();
  const forbidden = await f.call(
    'agent_submit',
    { agent: 'worker', prompt: 'No', idempotency_key: 'no' },
    false,
    f.old,
  );
  expect(forbidden.error).toBeDefined();
  expect(
    (await f.call('agent_submit', { agent: 'missing', prompt: 'No', idempotency_key: 'missing' }))
      .error,
  ).toBeDefined();
  await f.app.agents.cancel(voice.taskId);
  await waitAgentTask(f.app.store, task.id as typeof voice.taskId, 'waiting_input');
  expect(f.processes()).toBe(2);
  expect(f.app.store.record(second)!.state).toBe('queued');
  const request = f.app.inputs.list().find((input) => input.taskId === id)!;
  await f.app.inputs.answer({ requestId: request.requestId, outcome: 'declined' });
  await waitAgentTask(f.app.store, task.id as typeof voice.taskId, 'completed');
  const result = await f.call('agent_result', { task_id: id, offset: 0, length: 3 });
  expect(result.result).toMatchObject({
    structuredContent: {
      taskId: id,
      state: 'completed',
      output: 'Out',
      nextOffset: 3,
      outputTruncated: true,
    },
  });
  const serialized = JSON.stringify(result);
  expect(serialized).not.toContain('Voice task');
  expect(serialized).not.toContain('requestId');
  expect(serialized).not.toContain('backendSessionId');
  expect((await f.call('agent_cancel', { task_id: second })).error).toBeUndefined();
});

test('MCP Tasks use the same ID, defer during a call, cancel without a process, and survive restart without replay', async () => {
  const f = fixture(true);
  const sessionId = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(sessionId, 'client');
  const id = await f.submit('deferred', true);
  await waitAgentTask(
    f.app.store,
    f.app.store.record(id)!.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'queued',
  );
  expect(f.processes()).toBe(0);
  expect(await f.submit('deferred')).toBe(id);
  expect((await rpc(f.app.url, 'tasks/get', { taskId: id }, true, f.a)).result).toMatchObject({
    taskId: id,
    status: 'working',
    resultType: 'complete',
  });
  expect((await rpc(f.app.url, 'tasks/get', { taskId: id }, true, f.same)).error).toBeDefined();
  expect((await rpc(f.app.url, 'tasks/cancel', { taskId: id }, true, f.a)).error).toBeUndefined();
  expect((await rpc(f.app.url, 'tasks/get', { taskId: id }, true, f.a)).result['status']).toBe(
    'cancelled',
  );
  expect(f.processes()).toBe(0);
  const next = await f.submit('after-call', true);
  f.app.store.voiceStatus(sessionId, 'detached');
  const nextTask = f.app.store.record(next)!;
  await waitAgentTask(
    f.app.store,
    nextTask.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'waiting_input',
  );
  expect(f.processes()).toBe(1);
  f.app.close();
  const restarted = start(f.options);
  cleanup.push(() => restarted.close());
  const polled = await rpc(restarted.url, 'tasks/get', { taskId: next }, true, f.a);
  expect(polled.result).toMatchObject({
    taskId: next,
    status: 'failed',
    error: { message: 'Task outcome unknown' },
  });
  expect(f.processes()).toBe(1);
});

test('idempotency and profile capacity survive conversation switches and changed content conflicts', async () => {
  const f = fixture(true, undefined, undefined, undefined, undefined, 'none');
  const firstSession = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(firstSession, 'client');
  const id = await f.submit('once');
  const created = await fetch(f.app.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'new-conversation' },
  });
  expect(created.status).toBe(200);
  const secondSession = f.app.store.conversations.selected(f.options.cwd)!;
  expect(secondSession).not.toBe(firstSession);
  expect(await f.submit('once')).toBe(id);
  expect(f.app.store.record(id)!.sessionId).toBe(firstSession);
  expect(
    (await f.call('agent_submit', { agent: 'worker', prompt: 'changed', idempotency_key: 'once' }))
      .error,
  ).toBeDefined();
  const second = await f.submit('two');
  expect(f.app.store.record(second)!.state).not.toBe('completed');
  f.app.store.voiceStatus(firstSession, 'detached');
  const firstTask = f.app.store.record(id)!;
  await waitAgentTask(
    f.app.store,
    firstTask.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'waiting_input',
  );
  expect(f.processes()).toBe(1);
  expect(f.app.store.record(second)!.state).toBe('queued');
  expect((await f.call('agent_cancel', { task_id: id })).error).toBeUndefined();
  await waitAgentTask(
    f.app.store,
    f.app.store.record(second)!.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'waiting_input',
  );
  expect(f.processes()).toBe(2);
});

test('a job submitted to an inactive conversation survives asynchronous authorization', async () => {
  const f = fixture(false, 20, 'await Bun.stdin.text();', undefined, undefined, 'none');
  const background = f.app.store.resume(f.options.cwd);
  grantFixtureMessages(f.options, f.a.Authorization.slice(7), background.id);
  const notice = await f.call('notify', {
    text: 'Bind the earlier conversation to this client',
    priority: 'silent',
  });
  expect(notice.error).toBeUndefined();
  const created = await fetch(f.app.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'select-another-conversation' },
  });
  expect(created.status).toBe(200);
  expect(f.app.store.conversations.selected(f.options.cwd)).not.toBe(background.id);
  const input = {
    agent: 'worker',
    prompt: 'Run in the earlier conversation',
    idempotency_key: 'submit-in-background',
    conversation_id: background.conversationId,
  };
  expect((await f.call('agent_submit', input, false, f.same)).error?.code).toBe(-32004);
  const submitted = await f.call('agent_submit', input);
  expect(submitted.error).toBeUndefined();
  const { taskId } = submitted.result['structuredContent'] as { taskId: TaskId };
  expect(f.app.store.record(taskId)?.sessionId).toBe(background.id);
  await waitAgentTask(f.app.store, taskId, 'waiting_input');
  expect(f.processes()).toBe(1);
  expect((await f.call('agent_status', { task_id: taskId })).result).toMatchObject({
    structuredContent: { taskId, state: 'waiting_input' },
  });
  expect((await f.call('agent_cancel', { task_id: taskId })).error).toBeUndefined();
  await waitAgentTask(f.app.store, taskId, 'cancelled');
  expect((await f.call('agent_result', { task_id: taskId })).result).toMatchObject({
    structuredContent: { taskId, state: 'cancelled' },
  });
});

test('subscriptions send only the selected task state and its terminal result', async () => {
  const { post } = await import('./mcp-helper');
  const f = fixture(true);
  const sessionId = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(sessionId, 'client');
  const id = await f.submit('subscription', true);
  expect(
    (
      await rpc(
        f.app.url,
        'tasks/update',
        { taskId: id, inputResponses: { approval: { allow: true } } },
        true,
        f.a,
      )
    ).error,
  ).toBeUndefined();
  const foreign = await post(
    f.app.url,
    'subscriptions/listen',
    { notifications: { taskIds: [id] } },
    true,
    f.same,
  );
  expect(await foreign.text()).toContain('"error"');
  const stream = await post(
    f.app.url,
    'subscriptions/listen',
    { notifications: { taskIds: [id] } },
    true,
    f.a,
  );
  const reader = stream.body!.getReader();
  cleanup.push(() => {
    void reader.cancel();
  });
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(first).toContain('notifications/subscriptions/acknowledged');
  const resultPromise = (async () => {
    let received = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Stream ended before completion');
      received += new TextDecoder().decode(chunk.value);
      if (received.includes('"status":"completed"')) return received;
    }
  })();
  f.app.store.voiceStatus(sessionId, 'detached');
  const task = f.app.store.record(id)!;
  await waitAgentTask(
    f.app.store,
    task.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'waiting_input',
  );
  const input = f.app.inputs.list().find((item) => item.taskId === id)!;
  await f.app.inputs.answer({ requestId: input.requestId, outcome: 'declined' });
  const notification = await resultPromise;
  expect(notification).toContain('notifications/tasks');
  expect(notification).toContain('Output ');
  expect(notification).not.toContain('requestId');
  expect((await rpc(f.app.url, 'tasks/get', { taskId: id }, true, f.a)).result).toMatchObject({
    status: 'completed',
    result: { structuredContent: { taskId: id, contentKind: 'external' } },
  });
  await reader.cancel();
});

test('external submission obeys pre_tool denial before any task or process is created', async () => {
  const f = fixture(false, 20, 'process.exit(1)');
  const response = await f.call('agent_submit', {
    agent: 'worker',
    prompt: 'denied',
    idempotency_key: 'denied',
  });
  expect(response.error).toBeDefined();
  expect(f.processes()).toBe(0);
  expect(
    f.app.store
      .records(f.app.store.resume(f.options.cwd).id)
      .filter((record) => record.id.startsWith('task_')),
  ).toHaveLength(0);
});

for (const mode of ['ask', 'auto']) {
  test(`external ACP permissions preserve ${mode} approval mode`, async () => {
    const f = fixture(false, 20, '', 'acp-generic.mjs', mode);
    const id = await f.submit('permission');
    const task = f.app.store.record(id)!;
    const typed = task.id as ReturnType<typeof f.app.agents.submit>['taskId'];
    if (mode === 'ask') {
      await waitAgentTask(f.app.store, typed, 'waiting_input');
      const input = f.app.inputs.list().find((item) => item.taskId === id)!;
      expect(input.kind).toBe('permission');
      const externalAnswer = await f.call('request_answer', {
        request_id: input.requestId,
        outcome: 'answered',
        option_id: 'read-once',
      });
      expect(externalAnswer.error).toBeDefined();
      expect(f.app.store.record(id)!.state).toBe('waiting_input');
      await f.app.inputs.answer({
        requestId: input.requestId,
        outcome: 'answered',
        optionId: 'read-once',
      });
    }
    await waitAgentTask(f.app.store, typed, 'completed');
    expect((await f.call('agent_result', { task_id: id })).result).toMatchObject({
      structuredContent: { state: 'completed', output: 'declined:read-once' },
    });
    expect(f.app.store.events(0).some((event) => event.type === 'request.auto_allowed')).toBe(
      mode === 'auto',
    );
  });
}

test('REST and MCP share permission, conversation routing, idempotency, results and cancellation', async () => {
  const f = fixture(true);
  const sessionId = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(sessionId, 'client');
  const rest = (operation: string, value: object, headers = f.a, key = '') =>
    fetch(f.app.url + 'v1/agents/' + operation, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(value),
    });
  const input = { agent: 'worker', prompt: 'REST work' };
  const accepted = await rest('submit', input, f.a, 'rest-once');
  expect(accepted.status).toBe(200);
  const task = (await accepted.json()) as { taskId: string; state: string };
  const retry = await f.call('agent_submit', { ...input, idempotency_key: 'rest-once' });
  expect(retry.result).toMatchObject({ structuredContent: { taskId: task.taskId } });
  expect((await rest('submit', { ...input, prompt: 'Changed' }, f.a, 'rest-once')).status).toBe(
    409,
  );
  expect(
    (await rest('submit', { ...input, idempotency_key: 'different' }, f.a, 'header')).status,
  ).toBe(400);
  expect((await rest('submit', input, f.old, 'denied')).status).toBe(403);
  expect((await rest('submit', { ...input, agent: 'unknown' }, f.a, 'unknown')).status).toBe(403);
  expect((await rest('submit', input, { Authorization: 'Bearer invalid' }, 'invalid')).status).toBe(
    401,
  );
  for (const operation of ['status', 'result', 'cancel']) {
    expect((await rest(operation, { task_id: task.taskId }, f.same)).status).toBe(404);
    expect((await rest(operation, { task_id: 'bad' })).status).toBe(404);
  }
  expect(await (await rest('status', { task_id: task.taskId })).json()).toMatchObject({
    taskId: task.taskId,
    state: 'queued',
  });
  expect((await rest('cancel', { task_id: task.taskId })).status).toBe(200);
  expect(
    await (await rest('result', { task_id: task.taskId, offset: null, length: null })).json(),
  ).toMatchObject({ taskId: task.taskId, state: 'cancelled', contentKind: 'external' });
  const mcpId = await f.submit('mcp-to-rest');
  const mcpRetry = await rest(
    'submit',
    { agent: 'worker', prompt: 'mcp-to-rest' },
    f.a,
    'mcp-to-rest',
  );
  expect(await mcpRetry.json()).toMatchObject({ taskId: mcpId });
  expect(await (await rest('cancel', { task_id: mcpId })).json()).toMatchObject({
    state: 'cancelled',
  });
});

test('voice receives the sender notice and can name and cancel an external queued job with confirmation', async () => {
  const f = fixture(true);
  const sessionId = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(sessionId, 'client');
  const id = await f.submit('Read the external task');
  const delivery = f.app.attention.take?.('pause');
  expect(delivery?.mode).toBe('spoken');
  expect(delivery?.envelope.text).toContain('codex hat einen Auftrag geschickt.');
  const listed = await f.app.tools.invoke('agent_tasks', { offset: 0 });
  expect(listed.text).toContain(id);
  expect(listed.text).toContain('Read the external task');
  const prepared = await f.app.tools.invoke('agent_cancel', { task_id: id });
  const result = JSON.parse(prepared.text) as {
    result: { state: string; request: { requestId: string; question: string } };
  };
  expect(result.result.state).toBe('confirmation_required');
  expect(result.result.request.question).toContain('Read the external task');
  expect(f.app.store.record(id)!.state).toBe('queued');
  const answered = await f.app.tools.invoke('request_answer', {
    request_id: result.result.request.requestId,
    outcome: 'answered',
    option_id: 'cancel',
    scope: null,
    text: null,
    content_json: null,
  });
  expect((JSON.parse(answered.text) as { status: string }).status).toBe('succeeded');
  expect(f.app.store.record(id)!.state).toBe('cancelled');
  expect(f.processes()).toBe(0);
});

test('documented CLI flag creates a usable submission token without granting ordinary tokens', async () => {
  const f = fixture(true);
  const child = Bun.spawnSync(
    [
      process.execPath,
      'apps/cli/index.ts',
      'token',
      'create',
      'cli-agent',
      '--agent-submit',
      '--home',
      f.options.home,
    ],
    {
      env: { PATH: process.env.PATH },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  expect(child.exitCode).toBe(0);
  const token = new TextDecoder().decode(child.stdout).trim();
  const headers = { Authorization: `Bearer ${token}` };
  const response = await f.call(
    'agent_submit',
    { agent: 'worker', prompt: 'CLI proof', idempotency_key: 'cli-proof' },
    false,
    headers,
  );
  expect(response.error).toBeUndefined();
  expect(response.result).toMatchObject({
    structuredContent: { title: 'CLI proof', contentKind: 'external' },
  });
});

test('pre_tool also gates result reads, cancellation and Tasks subscriptions', async () => {
  const hook =
    'let text="";for await(const part of process.stdin)text+=part;const input=JSON.parse(text);if(input.toolName!=="agent_submit"){console.log(JSON.stringify({reason:"blocked operation"}));process.exit(2)}';
  const f = fixture(true, 20, hook);
  const sessionId = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(sessionId, 'client');
  const id = await f.submit('protected');
  for (const name of ['agent_status', 'agent_result', 'agent_cancel'])
    expect((await f.call(name, { task_id: id })).error).toBeDefined();
  for (const method of ['tasks/get', 'tasks/cancel'])
    expect((await rpc(f.app.url, method, { taskId: id }, true, f.a)).error).toBeDefined();
  const { post } = await import('./mcp-helper');
  const subscription = await post(
    f.app.url,
    'subscriptions/listen',
    { notifications: { taskIds: [id] } },
    true,
    f.a,
  );
  expect(await subscription.text()).toContain('blocked operation');
  expect(f.app.store.record(id)!.state).toBe('queued');
  expect(f.processes()).toBe(0);
});

test('REST and MCP return fixed forbidden and not-found errors without task details', async () => {
  const f = fixture(true);
  const id = await f.submit('private task title');
  const missing = 'task_' + '0'.repeat(26);
  const rest = (operation: string, input: object, headers = f.a) =>
    fetch(f.app.url + 'v1/agents/' + operation, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  const forbidden = await rest(
    'submit',
    { agent: 'worker', prompt: 'blocked', idempotency_key: 'blocked' },
    f.old,
  );
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toEqual({ error: 'Agent submission forbidden' });
  const denied = await f.call(
    'agent_submit',
    { agent: 'worker', prompt: 'blocked', idempotency_key: 'blocked' },
    false,
    f.old,
  );
  expect(denied.error).toEqual({ code: -32003, message: 'Agent submission forbidden' });
  for (const operation of ['status', 'result', 'cancel']) {
    for (const [taskId, headers] of [
      [id, f.same],
      [missing, f.a],
    ] as const) {
      const response = await rest(operation, { task_id: taskId }, headers);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'Task not found' });
      expect(
        (await f.call('agent_' + operation, { task_id: taskId }, false, headers)).error,
      ).toEqual({ code: -32004, message: 'Task not found' });
    }
  }
  expect((await rpc(f.app.url, 'tasks/get', { taskId: missing }, true, f.a)).error).toEqual({
    code: -32004,
    message: 'Task not found',
  });
});

test('abrupt browser loss releases held work after recovery grace without session.voice events', async () => {
  const f = fixture(true, undefined, undefined, undefined, undefined, 'none');
  const original = f.app.store.voiceStatus.bind(f.app.store);
  f.app.store.voiceStatus = () => {};
  cleanup.push(() => {
    f.app.store.voiceStatus = original;
  });
  const address = new URL(f.app.url);
  const socket = connect(Number(address.port), address.hostname);
  cleanup.push(() => {
    socket.destroy();
  });
  const ready = new Promise<void>((done, reject) => {
    const off = f.app.store.subscribe((event) => {
      if (event.type === 'connection.client') {
        off();
        done();
      }
    });
    cleanup.push(off);
    socket.once('error', reject);
    socket.once('connect', () =>
      socket.write(
        [
          'GET /v1/audio HTTP/1.1',
          `Host: ${address.host}`,
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: MDEyMzQ1Njc4OWFiY2RlZg==',
          'Sec-WebSocket-Protocol: ovh.audio.v1',
          '',
          '',
        ].join('\r\n'),
      ),
    );
    let headers = '',
      sent = false;
    socket.on('data', (data) => {
      if (sent) return;
      headers += data.toString();
      if (!headers.includes('\r\n\r\n')) return;
      if (!headers.startsWith('HTTP/1.1 101')) {
        reject(new Error('Fixture voice upgrade failed'));
        return;
      }
      sent = true;
      const hello = Buffer.from(JSON.stringify({ type: 'hello', version: 1, newStart: true }));
      socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | hello.length, 0, 0, 0, 0]), hello]));
    });
  });
  await ready;
  const cursor = f.app.store.watermark();
  const id = await f.submit('held until disconnect');
  const task = f.app.store.record(id)!;
  await waitAgentTask(
    f.app.store,
    task.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'queued',
  );
  expect(f.processes()).toBe(0);
  socket.destroy();
  await waitAgentTask(
    f.app.store,
    task.id as ReturnType<typeof f.app.agents.submit>['taskId'],
    'waiting_input',
  );
  expect(f.processes()).toBe(1);
  expect(f.app.store.events(cursor).filter((event) => event.type === 'session.voice')).toHaveLength(
    0,
  );
});

test('isolated API listener accepts jobs while the browser listener keeps all agent job paths private', async () => {
  const f = fixture(true);
  f.app.close();
  const path = join(f.options.home, 'config.toml');
  writeFileSync(
    path,
    readFileSync(path, 'utf8').replace(
      'config_version=1',
      'config_version=1\n[server]\napi_scope="local"\napi_port=0',
    ),
  );
  const app = start(f.options);
  cleanup.push(() => app.close());
  expect(app.apiUrl).toBeString();
  const input = { agent: 'worker', prompt: 'Private API work', idempotency_key: 'private-api' };
  const response = await fetch(app.apiUrl + 'v1/agents/submit', {
    method: 'POST',
    headers: { ...f.a, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  expect(response.status).toBe(200);
  const accepted = (await response.json()) as { taskId: string };
  const retry = await rpc(
    app.apiUrl!,
    'tools/call',
    { name: 'agent_submit', arguments: input },
    false,
    f.a,
  );
  expect(retry.result).toMatchObject({ structuredContent: { taskId: accepted.taskId } });
  for (const operation of ['submit', 'status', 'result', 'cancel']) {
    const browser = await fetch(app.url + 'v1/agents/' + operation, {
      method: 'POST',
      headers: { ...f.a, 'Content-Type': 'application/json' },
      body: JSON.stringify(operation === 'submit' ? input : { task_id: accepted.taskId }),
    });
    expect(browser.status).toBe(404);
    expect(await browser.json()).toEqual({ error: 'Route not found' });
  }
  expect((await rpc(app.url, 'server/discover', {}, true, f.a)).error).toBeDefined();
  expect((await fetch(app.url + 'v1/conversations', { headers: f.a })).status).toBe(401);
  expect((await fetch(app.apiUrl + 'v1/conversations', { headers: f.a })).status).toBe(404);
  expect(
    (
      await rpc(
        app.apiUrl!,
        'tools/call',
        { name: 'agent_cancel', arguments: { task_id: accepted.taskId } },
        false,
        f.a,
      )
    ).error,
  ).toBeUndefined();
});

test('two tokens with one sender see their own message, task result and replay only', async () => {
  const f = fixture();
  const watermark = f.app.store.watermark();
  const ids = [];
  const outputs = [];
  for (const [headers, text] of [
    [f.a, 'First private message'],
    [f.same, 'Second private message'],
  ] as const) {
    grantFixtureMessages(f.options, headers.Authorization.slice(7), f.app.messages.ports.sessionId);
    const message = await f.call(
      'notify',
      {
        text,
        priority: 'silent',
        idempotency_key: 'shared-notice-key',
      },
      false,
      headers,
    );
    const id = (message.result['structuredContent'] as { message: { id: string } }).message.id;
    const job = await f.call(
      'agent_submit',
      {
        agent: 'worker',
        prompt: text,
        idempotency_key: 'shared-job-key',
      },
      true,
      headers,
    );
    const taskId = job.result['taskId'] as ReturnType<typeof f.app.agents.submit>['taskId'];
    await waitAgentTask(f.app.store, taskId, 'waiting_input');
    const pending = f.app.inputs.list().find((item) => item.taskId === taskId)!;
    await f.app.inputs.answer({ requestId: pending.requestId, outcome: 'declined' });
    await waitAgentTask(f.app.store, taskId, 'completed');
    const result = await f.call('agent_result', { task_id: taskId }, false, headers);
    const output = (result.result['structuredContent'] as { output: string }).output;
    expect(output).toContain('Output ');
    ids.push({ id, taskId, text });
    outputs.push(output);
  }
  expect(ids[0]!.taskId).not.toBe(ids[1]!.taskId);
  expect(ids[0]!.id).not.toBe(ids[1]!.id);
  expect(outputs[0]).not.toBe(outputs[1]);

  for (const [index, headers] of [f.a, f.same].entries()) {
    const own = ids[index]!,
      other = ids[1 - index]!;
    const request = (path: string, method = 'GET', body?: object) =>
      fetch(f.app.url + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    expect(
      await (await request('v1/messages/get', 'POST', { message_id: own.id })).text(),
    ).toContain(own.text);
    expect((await request('v1/messages/get', 'POST', { message_id: other.id })).status).toBe(400);
    expect(
      await (await request('v1/agents/result', 'POST', { task_id: own.taskId })).text(),
    ).toContain(outputs[index]!);
    expect((await request('v1/agents/result', 'POST', { task_id: other.taskId })).status).toBe(404);
    expect(
      (await rpc(f.app.url, 'tasks/get', { taskId: own.taskId }, true, headers)).result,
    ).toMatchObject({ status: 'completed', taskId: own.taskId });
    expect(
      (await rpc(f.app.url, 'tasks/get', { taskId: other.taskId }, true, headers)).error?.code,
    ).toBe(-32004);
    expect((await request('v1/session')).status).toBe(403);
    expect((await request('v1/conversations')).status).toBe(403);
    const reader = (await request(`v1/events?after=${watermark}`)).body!.getReader();
    try {
      let seen = new TextDecoder().decode((await reader.read()).value);
      const last = await f.call(
        'notify',
        {
          text: 'End of replay',
          priority: 'silent',
          idempotency_key: 'replay-end',
        },
        false,
        headers,
      );
      const end = (last.result['structuredContent'] as { message: { id: string } }).message.id;
      while (!seen.includes(end)) {
        const part = await reader.read();
        if (part.done) throw new Error('Event stream ended before the live marker');
        seen += new TextDecoder().decode(part.value);
      }
      expect(seen).toContain(own.id);
      expect(seen).toContain(outputs[index]!);
      expect(seen).not.toContain(other.id);
      expect(seen).not.toContain(other.taskId);
      expect(seen).not.toContain(outputs[1 - index]!);
    } finally {
      await reader.cancel();
    }
  }
});

test('local rotation and CLI revocation stop both open stream types and leave another token usable', async () => {
  const f = fixture(true);
  const sessionId = f.app.store.resume(f.options.cwd).id;
  f.app.store.connect(sessionId, 'client');
  const original = createToken(f.options, 'rotating', true);
  const headers = { Authorization: `Bearer ${original}` };
  const entry = listTokens(f.options).find((token) => token.sender === 'rotating')!;
  expect(entry.id).not.toBe(original);
  grantFixtureMessages(f.options, original, sessionId);
  grantFixtureMessages(f.options, f.a.Authorization.slice(7), sessionId);
  const ask = await f.call(
    'ask',
    {
      question: 'Pending for rotation?',
      idempotency_key: 'rotation-question',
    },
    true,
    headers,
  );
  const message = ask.result['taskId'] as string;
  const accepted = await f.call(
    'agent_submit',
    {
      agent: 'worker',
      prompt: 'Keep ownership',
      idempotency_key: 'rotation-task',
    },
    true,
    headers,
  );
  const taskId = accepted.result['taskId'] as TaskId;
  expect(f.app.store.record(taskId)?.sessionId).toBe(sessionId);
  const response = await post(
    f.app.url,
    'subscriptions/listen',
    { notifications: { taskIds: [message] } },
    true,
    headers,
  );
  const subscription = response.body!.getReader();
  expect(new TextDecoder().decode((await subscription.read()).value)).toContain('acknowledged');
  const eventReader = (await fetch(f.app.url + 'v1/events', { headers })).body!.getReader();
  await eventReader.read();
  const replacement = rotateToken(f.options, entry.id);
  const rotated = { Authorization: `Bearer ${replacement}` };
  expect((await fetch(f.app.url + 'v1/events', { headers })).status).toBe(401);
  expect((await eventReader.read()).done).toBe(true);
  expect((await subscription.read()).done).toBe(true);
  expect((await f.call('agent_status', { task_id: taskId }, false, rotated)).result).toMatchObject({
    structuredContent: { taskId, state: 'queued' },
  });
  expect((await f.call('agent_result', { task_id: taskId }, false, rotated)).result).toMatchObject({
    structuredContent: { taskId },
  });
  expect((await f.call('agent_cancel', { task_id: taskId }, false, rotated)).result).toMatchObject({
    structuredContent: { taskId, state: 'cancelled' },
  });
  const retained = await fetch(f.app.url + 'v1/messages/get', {
    method: 'POST',
    headers: rotated,
    body: JSON.stringify({ message_id: message }),
  });
  expect(await retained.json()).toMatchObject({ message: { id: message } });
  const entered = Promise.withResolvers<void>();
  const unwatch = f.app.store.subscribe((event) => {
    if (
      event.type === 'record.changed' &&
      JSON.stringify(event.data).includes('Waiting on revocation?')
    )
      entered.resolve();
  });
  cleanup.push(unwatch);
  const waiting = fetch(f.app.url + 'v1/messages/ask', {
    method: 'POST',
    headers: rotated,
    body: JSON.stringify({
      question: 'Waiting on revocation?',
      sender: 'rotating',
      idempotency_key: 'wait-for-revocation',
      wait_seconds: 25,
    }),
  });
  await entered.promise;
  unwatch();
  const unaffected = (await fetch(f.app.url + 'v1/events', { headers: f.a })).body!.getReader();
  cleanup.push(() => {
    void unaffected.cancel();
  });
  await unaffected.read();
  const active = (await fetch(f.app.url + 'v1/events', { headers: rotated })).body!.getReader();
  await active.read();
  const next = listTokens(f.options).find((token) => token.sender === 'rotating')!;
  expect(next.id).toBe(entry.id);
  const revoked = Bun.spawnSync(
    [process.execPath, 'run', 'ovh', 'token', 'revoke', next.id, '--home', f.options.home],
    { cwd: process.cwd() },
  );
  expect(revoked.exitCode).toBe(0);
  expect((await waiting).status).toBe(401);
  expect((await active.read()).done).toBe(true);
  expect((await fetch(f.app.url + 'v1/events', { headers: rotated })).status).toBe(401);
  expect(
    (await f.call('notify', { text: 'Still connected', priority: 'silent' })).error,
  ).toBeUndefined();
  expect(new TextDecoder().decode((await unaffected.read()).value)).toContain('Still connected');
});

test('an invalid bearer cannot fall back to the unauthenticated loopback operator', async () => {
  const f = fixture(false, undefined, undefined, undefined, undefined, 'none');
  const invalid = { Authorization: 'Bearer fixture-invalid' };
  const request = (headers?: HeadersInit) =>
    fetch(f.app.url + 'v1/session', headers ? { headers } : {});
  expect((await request(invalid)).status).toBe(401);
  expect((await request(f.a)).status).toBe(403);
  expect((await request()).status).toBe(200);
});

test('changing transcript verification keeps a local token, its question and its job', async () => {
  const f = fixture(false, 20, '', 'acp-pool-peer.mjs', 'ask', 'none');
  const rest = (path: string, headers?: HeadersInit, body?: object) =>
    fetch(new URL(path, f.app.url), {
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  const create = await rest('/v1/settings/coding-agents', undefined, {
    action: 'create',
    sender: 'laptop',
    submit: true,
  });
  const { token, settings } = (await create.json()) as CodingAgentTokenResult;
  const { id } = settings.tokens.find(({ sender }) => sender === 'laptop')!;
  const owner = { Authorization: `Bearer ${token}` };
  const same = { Authorization: `Bearer ${createToken(f.options, 'laptop')}` };
  const session = f.app.messages.ports.sessionId;
  grantFixtureMessages(f.options, token!, session);
  const entry = f.app.store.transcript(session, {
    role: 'user',
    text: 'Proof fixture',
    origin: 'voice',
    hearing: 'received',
  })!;
  const verify = (headers = owner) =>
    rest(`/v1/sessions/${session}/transcript?ids=${entry.sequence}`, headers);
  const ask = await rest('/v1/messages/ask', owner, {
    sender: 'laptop',
    question: 'Which branch?',
    wait_seconds: 0,
    idempotency_key: 'laptop-question',
  });
  expect(ask.status).toBe(200);
  const message_id = ((await ask.json()) as { message: { id: string } }).message.id;
  const message = (headers = owner) => rest('/v1/messages/get', headers, { message_id });
  const job = { agent: 'worker', prompt: 'Check the fixture', idempotency_key: 'laptop-job' };
  const submit = (headers = owner) => rest('/v1/agents/submit', headers, job);
  const started = await submit();
  expect(started.status).toBe(200);
  const { taskId } = (await started.json()) as { taskId: TaskId };
  await waitAgentTask(f.app.store, taskId, 'waiting_input');
  const status = (headers = owner) => rest('/v1/agents/status', headers, { task_id: taskId });
  const change = (transcriptVerify: boolean, headers?: HeadersInit) =>
    rest('/v1/settings/coding-agents', headers, {
      action: 'set-transcript-verify',
      id,
      transcriptVerify,
    });
  expect((await verify()).status).toBe(403);
  expect((await change(true, same)).status).toBe(403);
  const beforeGrant = (await rest('/v1/events', owner)).body!.getReader();
  cleanup.push(() => void beforeGrant.cancel().catch(() => {}));
  expect((await beforeGrant.read()).done).toBe(false);
  const grant = await change(true);
  expect(grant.status).toBe(200);
  expect((await beforeGrant.read()).done).toBe(true);
  expect(await grant.json()).not.toHaveProperty('token');
  expect(await (await verify()).json()).toMatchObject({ entries: [{ text: 'Proof fixture' }] });
  expect((await verify(same)).status).toBe(403);
  const stream = (await rest('/v1/events', owner)).body!.getReader();
  cleanup.push(() => void stream.cancel().catch(() => {}));
  expect((await stream.read()).done).toBe(false);
  expect((await change(false)).status).toBe(200);
  expect((await stream.read()).done).toBe(true);
  expect((await verify()).status).toBe(403);
  expect((await message()).status).toBe(200);
  const requestId = f.app.messages.get(message_id).details.requestId!;
  const answer = await rest(
    '/v1/requests/answer',
    { Origin: new URL(f.app.url).origin },
    {
      requestId,
      outcome: 'answered',
      text: 'Use the fixture branch.',
    },
  );
  expect(answer.status).toBe(200);
  expect(await (await message()).json()).toMatchObject({
    message: { id: message_id, state: 'answered' },
    details: { answer: { text: 'Use the fixture branch.' } },
  });
  expect((await message(same)).status).toBe(400);
  expect((await status()).status).toBe(200);
  expect((await status(same)).status).toBe(404);
  expect((await submit(same)).status).toBe(403);
  expect(await (await submit()).json()).toMatchObject({ taskId });
  expect(listTokens(f.options).find((token) => token.id === id)).toEqual({
    id,
    sender: 'laptop',
    submit: true,
  });
  const active = (await rest('/v1/events', owner)).body!.getReader();
  cleanup.push(() => void active.cancel().catch(() => {}));
  expect((await active.read()).done).toBe(false);
  expect(
    (await rest('/v1/settings/coding-agents', undefined, { action: 'revoke', id })).status,
  ).toBe(200);
  expect((await active.read()).done).toBe(true);
  expect((await message()).status).toBe(401);
  expect((await status()).status).toBe(401);
  expect((await submit()).status).toBe(401);
  expect(f.processes()).toBe(1);
}, 10000);

test('a fresh client can update its confirmed open task at the origin after selection changes', async () => {
  const f = fixture(false, 20, '', 'acp-pool-peer.mjs', 'ask', 'none');
  const origin = f.app.messages.ports.sessionId;
  const accepted = await f.call('agent_submit', {
    agent: 'worker',
    prompt: 'Stay in the origin',
    idempotency_key: 'submit-for-origin',
  });
  const { taskId } = accepted.result['structuredContent'] as { taskId: TaskId };
  await waitAgentTask(f.app.store, taskId, 'waiting_input');
  const selection = await fetch(f.app.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': 'select' },
  });
  expect(selection.status).toBe(200);
  expect(f.app.messages.ports.sessionId).not.toBe(origin);
  const update = {
    sender: 'codex',
    text: 'Task update',
    priority: 'silent',
    idempotency_key: 'task-update',
  };
  const send = (payload: object, headers = f.a) =>
    fetch(f.app.url + 'v1/messages/notify', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  expect((await send(update)).status).toBe(403);
  expect((await send({ ...update, task_id: taskId }, f.same)).status).toBe(400);
  const owned = { ...update, task_id: taskId };
  const response = await send(owned);
  expect(response.status).toBe(200);
  const view = (await response.json()) as import('@ovh/core/contracts').MessageView;
  const { message } = view;
  expect(message.sessionId).toBe(origin);
  expect(view.details.taskId).toBe(taskId);
  expect(f.app.messages.list()).toHaveLength(0);

  const mcpRetry = await f.call('notify', owned, false);
  expect(mcpRetry.result['structuredContent']).toMatchObject({ message: { id: message.id } });
  await f.call('agent_cancel', { task_id: taskId });
  await waitAgentTask(f.app.store, taskId, 'cancelled');
  expect((await send({ ...owned, idempotency_key: 'closed-task' })).status).toBe(409);
  expect((await send({ ...update, idempotency_key: 'completed-is-not-a-grant' })).status).toBe(403);
  expect(await (await send(owned)).json()).toMatchObject({ message: { id: message.id } });
  expect(
    f.app.store.messages(origin).filter(({ data }) => JSON.stringify(data).includes(update.text)),
  ).toHaveLength(1);
});
