import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import type {
  AgentAcceptance,
  AgentEvent,
  CallId,
  ConversationId,
  ConversationSelection,
  ConversationView,
  JsonValue,
  RequestId,
  ToolCallData,
  TaskId,
} from '@ovh/core/contracts';
import { cleanup as fixtureCleanup, httpPeer, put, workspace } from './mcp-helpers';
import { taskServer, taskId as remoteTaskId } from './mcp-task-peer';
import { invoke, recoveryBrowser, recoveryProcess } from './recovery-helper';
import type { RecoveryProcess, RecoveryState } from './recovery-helper';

const prompt = 'Check the tests in this project. I am hanging up now.';
const result = 'Project tests passed.';
const agentCommand = { agent: 'worker', prompt, idempotency_key: 'project-tests' };
const remoteCommand = {
  name: 'sessions__ask_session',
  arguments: JSON.stringify({ name: 'research', text: prompt }),
};
const cleanup: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  for (const close of fixtureCleanup.splice(0).reverse()) close();
});

function acpPeer(mode: 'run' | 'permission') {
  const settlement = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const control = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      started.resolve();
      return settlement.promise;
    },
  });
  cleanup.push(() => {
    settlement.resolve(new Response(null, { status: 503 }));
    void control.stop(true);
  });
  return {
    started: started.promise,
    release: (response: Response) => settlement.resolve(response),
    config: `
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([
      resolve('tests/fixtures/acp-continuation-peer.mjs'),
      'acp.jsonl',
      mode === 'run' ? control.url.href : 'permission',
    ])}
`,
  };
}

function fixture(extra = '') {
  const workspaceOptions = workspace(`
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="test-backend"
transport="webrtc"
[profile.dispatcher]
adapter="openai"
model="test-backend"
api_key="env:OPENAI_API_KEY"
[profile.idle]
policy="active"
${extra}`);
  const options = { ...workspaceOptions, observeModels: true };
  return {
    ...options,
    async launch() {
      const child = await recoveryProcess(options);
      cleanup.push(child.kill);
      return child;
    },
    wire() {
      return readFileSync(join(options.cwd, 'acp.jsonl'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string; [key: string]: unknown });
    },
  };
}

function remoteFixture() {
  const server = taskServer({ answer: result });
  const f = fixture();
  put(
    join(f.home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
url="${server.url}mcp"
`,
  );
  return { ...f, server };
}

function externalAgentFixture() {
  const agentSession = 'fixture-session';
  const string = { type: 'string' };
  const schemas = {
    submit: { session: string, taskId: string, prompt: string, idempotencyKey: string },
    status: { session: string, taskId: string },
    result: { session: string, taskId: string },
    answer: { session: string, answer: { type: 'object' } },
  };
  const calls: { name: string | undefined; args: JsonValue | undefined }[] = [];
  const peer = httpPeer({
    tools: Object.entries(schemas).map(([name, properties]) => ({
      name,
      inputSchema: { type: 'object', properties, required: Object.keys(properties) },
    })),
    result(name, args) {
      calls.push({ name, args });
      return {
        structuredContent:
          name === 'submit'
            ? { state: 'accepted', sessionId: agentSession }
            : name === 'answer'
              ? { accepted: true }
              : { state: 'running', output: '' },
        content: [],
      };
    },
  });
  const f = fixture(`
[profile.agents.worker]
backend="external-mcp"
sessionRef="${agentSession}"
sender="fixture-agent"
[profile.agents.worker.operations]
submit="agent__submit"
status="agent__status"
result="agent__result"
answer="agent__answer"
`);
  put(
    join(f.home, 'mcp.toml'),
    `config_version=1
[servers.agent]
transport="http"
url="${peer.url}"
`,
  );
  const token = createToken(f, 'fixture-agent');
  const other = createToken(f, 'other-agent');
  return {
    ...f,
    peer,
    calls,
    event(child: RecoveryProcess, value: AgentEvent, key: string, owner = true) {
      return request(child, '/v1/agents/events', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner ? token : other}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify(value),
      });
    },
    submission(taskId: TaskId) {
      return {
        name: 'submit',
        args: { taskId, session: agentSession, prompt, idempotencyKey: 'project-tests' },
      };
    },
  };
}

const state = (child: RecoveryProcess) => child.command<RecoveryState>('state');
async function remoteStatus(child: RecoveryProcess, callId: CallId) {
  const call = (await state(child)).calls.find(({ id }) => id === callId);
  return (call?.data as ToolCallData | undefined)?.remoteTask;
}
const request = (child: RecoveryProcess, path: string, init?: RequestInit) =>
  fetch(new URL(path, child.url), init);
const read = async <T>(response: Response): Promise<T> => {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const history = async (child: RecoveryProcess, id: ConversationId) =>
  read<ConversationView>(await request(child, `/v1/conversations/${id}`));
async function select(child: RecoveryProcess, id?: ConversationId) {
  const route = id ? `/v1/conversations/${id}/resume` : '/v1/conversations';
  return read<ConversationSelection>(
    await request(child, route, {
      method: 'POST',
      headers: { 'Idempotency-Key': id ? 'return-to-a' : 'open-b' },
    }),
  );
}
async function connect(child: RecoveryProcess, resumeToken?: string) {
  const browser = recoveryBrowser(child.url);
  cleanup.push(() => browser.ws.close());
  return { ...browser, welcome: await browser.hello(resumeToken) };
}
async function hangup(browser: Awaited<ReturnType<typeof connect>>) {
  browser.ws.send(JSON.stringify({ type: 'finish' }));
  await browser.closed;
}
async function waitFor<T>(
  description: string,
  check: () => T | undefined | Promise<T | undefined>,
): Promise<T> {
  const end = Date.now() + 8_000;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await Bun.sleep(25);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}
async function submitAgent(child: RecoveryProcess, call = 'check-project') {
  const accepted = await invoke(child, call, 'agent_submit', agentCommand);
  expect(accepted).toMatchObject({ status: 'succeeded', result: { state: 'accepted' } });
  return accepted.result as AgentAcceptance;
}
async function confirmedAgent(child: RecoveryProcess, taskId: TaskId) {
  const task = await waitFor('agent start confirmation', async () =>
    (await state(child)).snapshot.tasks.find(
      (item) => item.id === taskId && item.state === 'running',
    ),
  );
  expect(task.data['startState']).toBe('confirmed');
  const { agentId, backendGen } = task.data;
  if (typeof agentId !== 'string' || typeof backendGen !== 'number')
    throw new Error('Missing agent identity on confirmed task');
  return { taskId, agentId: parseId('agt', agentId), backendGen };
}
async function externalPermission(
  child: RecoveryProcess,
  f: ReturnType<typeof externalAgentFixture>,
) {
  const { taskId } = await submitAgent(child);
  const identity = await confirmedAgent(child, taskId);
  const requestId = parseId('req', 'req_' + '7'.repeat(26));
  const pending = {
    taskId,
    backendGen: identity.backendGen,
    requestId,
    source: 'fixture-agent',
    kind: 'permission',
    correlationId: 'run-tests',
    question: 'May the agent run the project tests?',
    options: [
      { id: 'once', label: 'Allow once', kind: 'allow_once' },
      { id: 'reject', label: 'Reject once', kind: 'reject_once' },
    ],
    details: {},
  } as const;
  const event: AgentEvent = {
    type: 'request',
    ...identity,
    request: { ...pending, options: [...pending.options] },
  };
  expect((await f.event(child, event, 'permission', false)).status).toBe(404);
  expect((await f.event(child, event, 'permission')).status).toBe(200);
  expect((await f.event(child, event, 'permission')).status).toBe(200);
  expect((await state(child)).inputs).toMatchObject([{ requestId, taskId, kind: 'permission' }]);
  return { ...identity, requestId };
}
async function submitRemote(child: RecoveryProcess) {
  expect(
    await invoke(child, 'discover-sessions', 'mcp_discover', { server: 'sessions' }),
  ).toMatchObject({ status: 'succeeded' });
  const accepted = await invoke(child, 'check-project', 'mcp_call', remoteCommand);
  expect(accepted).toMatchObject({ status: 'succeeded', result: { taskId: remoteTaskId } });
  return (accepted.result as { callId: CallId }).callId;
}
function modelRequests({ requests }: RecoveryState) {
  return requests.filter(({ type }) => type === 'response.create' || type === 'dispatcher.turn');
}
function expectRemoteEffects(server: ReturnType<typeof taskServer>) {
  expect(server.calls).toEqual([expect.objectContaining({ name: 'research', text: prompt })]);
  expect(server.requests.some(({ method }) => method === 'tasks/get')).toBe(true);
  expect([...new Set(server.requests.map(({ method }) => method))].sort()).toEqual([
    'server/discover',
    'tasks/get',
    'tools/call',
    'tools/list',
  ]);
}
const answer = (child: RecoveryProcess, requestId: RequestId, optionId: string) =>
  request(child, '/v1/requests/answer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId, outcome: 'answered', optionId }),
  });

for (const adapter of ['ACP', 'external-mcp', 'MCP Tasks'] as const) {
  test(`${adapter} stores one result in A after hangup while B is speaking`, async () => {
    const local = adapter === 'ACP' ? acpPeer('run') : undefined;
    const remote = adapter === 'MCP Tasks' ? remoteFixture() : undefined;
    const external = adapter === 'external-mcp' ? externalAgentFixture() : undefined;
    const f = remote ?? external ?? fixture(local!.config);
    const child = await f.launch();
    const first = await connect(child);
    const original = (await state(child)).snapshot.session;
    const a = conversationId(original.id);
    await child.command('provider', { type: 'session.input_transcript.delta', delta: prompt });
    const expected = remote
      ? { kind: 'task_reply', source: 'sessions', callId: await submitRemote(child) }
      : { kind: 'agent_result', source: 'worker' };
    const accepted = remote ? undefined : await submitAgent(child);
    if (local) await local.started;
    const identity = accepted && (await confirmedAgent(child, accepted.taskId));
    const before = await state(child);
    if (local) {
      const processes = await waitFor('accepted ACP processes', () => {
        const starts = f.wire().filter(({ type }) => type === 'process');
        return Promise.resolve(starts.length >= before.snapshot.tasks.length ? starts : undefined);
      });
      expect(processes).toHaveLength(1);
    }
    if (accepted) expect(before.snapshot.tasks.map(({ id }) => id)).toEqual([accepted.taskId]);
    await hangup(first);
    const b = (await select(child)).conversation.id;
    expect(b).not.toBe(a);
    const second = await connect(child);
    const whileB = await state(child);
    await child.command('provider', {
      type: 'session.input_transcript.delta',
      delta: 'This is conversation B.',
    });
    if (remote) remote.server.set('completed');
    else if (external && identity) {
      const completed: AgentEvent = { ...identity, type: 'completed', output: result };
      expect((await external.event(child, completed, 'completed', false)).status).toBe(404);
      expect((await external.event(child, completed, 'completed')).status).toBe(200);
      expect((await external.event(child, completed, 'completed')).status).toBe(200);
    } else local!.release(new Response(result));

    await waitFor('result in A', async () =>
      (await history(child, a)).entries.find((entry) => entry.text === result),
    );
    const originalHistory = (await history(child, a)).entries;
    expect(originalHistory[0]).toMatchObject({ role: 'user', text: prompt });
    const saved = originalHistory.filter((entry) => entry.text === result);
    expect(saved).toMatchObject([
      {
        conversationId: a,
        origin: 'agent',
        ...(accepted ? { taskId: accepted.taskId } : {}),
        toolEvent: { ...expected, state: 'completed' },
      },
    ]);
    const other = await history(child, b);
    expect(other.entries.map((entry) => entry.text)).toEqual(['This is conversation B.']);
    const after = await state(child);
    const trafficB = JSON.stringify(after.requests.slice(whileB.requests.length));
    expect(trafficB).not.toContain(result);
    expect(trafficB).not.toContain(accepted?.taskId ?? expected.callId);
    expect(modelRequests(after)).toEqual(modelRequests(before));
    expect(after.requests.filter(({ type }) => type === 'session.start')).toHaveLength(2);

    await hangup(second);
    expect((await select(child, a)).conversation.id).toBe(a);
    await connect(child);
    expect((await history(child, a)).entries.filter((entry) => entry.text === result)).toEqual(
      saved,
    );
    const returned = await state(child);
    expect(modelRequests(returned)).toEqual(modelRequests(before));
    expect(returned.requests.filter(({ type }) => type === 'session.start')).toHaveLength(3);
    if (remote) {
      expectRemoteEffects(remote.server);
      expect(remote.server.requests.filter(({ state }) => state === 'completed')).toHaveLength(1);
    } else if (external) {
      expect(external.calls).toEqual([external.submission(accepted!.taskId)]);
    } else {
      expect(f.wire()).toEqual([
        { type: 'process' },
        { type: 'prompt', blocks: [{ type: 'text', text: prompt }] },
        { type: 'result', text: result },
      ]);
    }
  }, 15_000);
}

test('ACP keeps an open permission through client loss and forwards only the explicit rejection', async () => {
  const f = fixture(acpPeer('permission').config);
  const child = await f.launch();
  const first = await connect(child);
  const accepted = await submitAgent(child);
  const pending = await waitFor('ACP permission', async () => (await state(child)).inputs[0]);
  expect(pending).toMatchObject({ taskId: accepted.taskId, kind: 'permission' });
  const before = await state(child);
  first.ws.close();
  await first.closed;
  expect(first.welcome.resumeToken).toBeDefined();
  const resumed = await connect(child, first.welcome.resumeToken);
  expect(resumed.welcome).toMatchObject({
    resumed: true,
    providerGen: first.welcome.providerGen + 1,
  });
  expect((await state(child)).inputs).toEqual([pending]);
  expect(f.wire().map(({ type }) => type)).toEqual(['process', 'prompt']);
  expect((await answer(child, pending.requestId, 'made-up-option')).status).toBe(400);
  expect((await state(child)).inputs).toEqual([pending]);
  expect((await answer(child, pending.requestId, 'reject')).status).toBe(200);
  expect(await child.wait('task:terminal')).toMatchObject({
    id: accepted.taskId,
    state: 'completed',
  });
  expect((await answer(child, pending.requestId, 'reject')).status).toBe(200);
  expect((await answer(child, pending.requestId, 'once')).status).toBe(409);
  expect(f.wire().slice(2)).toEqual([
    { type: 'permission', result: { outcome: { outcome: 'selected', optionId: 'reject' } } },
    { type: 'result', text: 'Test command declined.' },
  ]);
  expect(modelRequests(await state(child))).toEqual(modelRequests(before));
}, 15_000);

test('ACP expires unanswered permission after SIGKILL and never restarts the unknown task', async () => {
  const f = fixture(acpPeer('permission').config);
  let child = await f.launch();
  const first = await connect(child);
  const { taskId } = await submitAgent(child);
  const pending = await waitFor('ACP permission', async () => (await state(child)).inputs[0]);
  await hangup(first);
  const before = await state(child);
  expect(before.inputs).toEqual([pending]);
  expect(before.snapshot.tasks).toMatchObject([{ id: taskId, state: 'waiting_input' }]);
  expect(f.wire().map(({ type }) => type)).toEqual(['process', 'prompt']);
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  child = await f.launch();
  const restored = await state(child);
  expect(restored.snapshot.session.id).toBe(before.snapshot.session.id);
  expect(restored.snapshot.tasks).toMatchObject([{ id: taskId, state: 'unknown' }]);
  expect(restored.inputs).toEqual([]);
  expect(restored.requests).toEqual([]);
  expect(restored.records.find(({ id }) => id === pending.requestId)?.state).toBe('expired');
  expect((await answer(child, pending.requestId, 'once')).status).toBe(400);
  await connect(child);
  expect((await submitAgent(child, 'retry-project')).taskId).toBe(taskId);
  expect((await state(child)).snapshot.tasks).toMatchObject([{ id: taskId, state: 'unknown' }]);
  expect(f.wire().map(({ type }) => type)).toEqual(['process', 'prompt']);
}, 15_000);

test('ACP process loss produces an unknown outcome without starting again', async () => {
  const local = acpPeer('run');
  const f = fixture(local.config);
  const child = await f.launch();
  await connect(child);
  const { taskId } = await submitAgent(child);
  await local.started;
  local.release(new Response(null, { status: 503 }));
  const outcome = await child.wait<{ id: TaskId; state: string }>('task:terminal');
  expect(outcome).toMatchObject({ id: taskId, state: 'unknown' });
  expect((await submitAgent(child, 'retry-project')).taskId).toBe(taskId);
  expect(f.wire().map(({ type }) => type)).toEqual(['process', 'prompt']);
}, 15_000);

test('MCP Tasks keeps a known handle across transport loss and SIGKILL without granting remote input', async () => {
  const f = remoteFixture();
  let child = await f.launch();
  const browser = await connect(child);
  const callId = await submitRemote(child);
  const before = await state(child);
  const a = conversationId(before.snapshot.session.id);
  f.server.set('input_required');
  const inputNotice = await waitFor('remote input requirement', async () =>
    (await history(child, a)).entries.find(
      ({ toolEvent }) => toolEvent?.state === 'input_required',
    ),
  );
  expect(inputNotice.toolEvent).toMatchObject({ kind: 'task_reply', callId, source: 'sessions' });
  await hangup(browser);
  f.server.set('lost');
  await waitFor('failed MCP status poll', () =>
    f.server.requests.find(({ state }) => state === 'lost'),
  );
  expect(await remoteStatus(child, callId)).toMatchObject({
    state: 'input_required',
    taskId: remoteTaskId,
  });
  const polls = f.server.requests.length;
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  f.server.set('input_required');
  child = await f.launch();
  await waitFor('poll of the same handle after restart', () =>
    f.server.requests.slice(polls).find(({ state }) => state === 'input_required'),
  );
  expect(await remoteStatus(child, callId)).toMatchObject({
    state: 'input_required',
    taskId: remoteTaskId,
  });
  expect((await state(child)).inputs).toEqual([]);
  expect(
    (await history(child, a)).entries.filter(({ toolEvent }) => toolEvent?.kind === 'task_reply'),
  ).toEqual([inputNotice]);
  expectRemoteEffects(f.server);

  // The independent peer finishes after its own input arrives.
  f.server.set('completed');
  const completion = await waitFor('recovered remote result', async () =>
    (await history(child, a)).entries.find((entry) => entry.text === result),
  );
  expect(
    (await history(child, a)).entries.filter(({ toolEvent }) => toolEvent?.kind === 'task_reply'),
  ).toEqual([inputNotice, completion]);
  expect(f.server.requests.filter(({ state }) => state === 'completed')).toHaveLength(1);
  expect(await remoteStatus(child, callId)).toMatchObject({
    state: 'completed',
    taskId: remoteTaskId,
  });
  const after = await state(child);
  expect(after.requests).toEqual([]);
  expectRemoteEffects(f.server);
}, 15_000);

test('MCP Tasks reports an unverifiable outcome in A without repeating the accepted call', async () => {
  const f = remoteFixture();
  const child = await f.launch();
  const browser = await connect(child);
  const a = conversationId((await state(child)).snapshot.session.id);
  const callId = await submitRemote(child);
  await hangup(browser);
  f.server.set('invalid');
  const notice = await waitFor('unverifiable remote result', async () =>
    (await history(child, a)).entries.find(({ toolEvent }) => toolEvent?.state === 'unknown'),
  );
  expect(notice.toolEvent).toMatchObject({ kind: 'task_reply', source: 'sessions', callId });
  expect(await remoteStatus(child, callId)).toMatchObject({
    state: 'unknown',
    taskId: remoteTaskId,
  });
  expectRemoteEffects(f.server);
}, 15_000);

test('external-mcp preserves permission through client loss and forwards only the explicit rejection', async () => {
  const f = externalAgentFixture();
  const child = await f.launch();
  const first = await connect(child);
  const { taskId, requestId } = await externalPermission(child, f);
  const before = await state(child);
  first.ws.close();
  await first.closed;
  expect(first.welcome.resumeToken).toBeDefined();
  const resumed = await connect(child, first.welcome.resumeToken);
  expect(resumed.welcome).toMatchObject({
    resumed: true,
    providerGen: first.welcome.providerGen + 1,
  });
  expect((await state(child)).inputs).toEqual(before.inputs);
  expect(f.calls).toEqual([f.submission(taskId)]);
  expect((await answer(child, requestId, 'made-up-option')).status).toBe(400);
  expect((await answer(child, requestId, 'reject')).status).toBe(200);
  expect((await answer(child, requestId, 'reject')).status).toBe(200);
  expect((await answer(child, requestId, 'once')).status).toBe(409);
  expect(f.calls).toEqual([
    f.submission(taskId),
    {
      name: 'answer',
      args: {
        session: 'fixture-session',
        answer: { requestId, outcome: 'answered', optionId: 'reject' },
      },
    },
  ]);
  expect(modelRequests(await state(child))).toEqual(modelRequests(before));
}, 15_000);

test('external-mcp leaves an accepted task unknown when the MCP connection is lost', async () => {
  const f = externalAgentFixture();
  const child = await f.launch();
  await connect(child);
  const { taskId } = await submitAgent(child);
  await confirmedAgent(child, taskId);
  await f.peer.stop();
  expect(await invoke(child, 'read-external-status', 'status', statusArgs(taskId))).toMatchObject({
    status: 'succeeded',
    result: { taskId, state: 'unknown' },
  });
  expect((await submitAgent(child, 'retry-project')).taskId).toBe(taskId);
  expect((await state(child)).snapshot.tasks).toMatchObject([{ id: taskId, state: 'unknown' }]);
  expect(f.calls).toEqual([f.submission(taskId)]);
}, 15_000);

test('external-mcp preserves unknown after SIGKILL and expires the unanswered backend permission', async () => {
  const f = externalAgentFixture();
  let child = await f.launch();
  const first = await connect(child);
  const { requestId, ...identity } = await externalPermission(child, f);
  const { taskId } = identity;
  await hangup(first);
  const before = await state(child);
  expect(before.snapshot.tasks).toMatchObject([{ id: taskId, state: 'waiting_input' }]);
  expect(before.inputs).toMatchObject([{ requestId, taskId }]);
  expect(f.calls).toEqual([f.submission(taskId)]);
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });

  child = await f.launch();
  const restored = await state(child);
  expect(restored.snapshot.session.id).toBe(before.snapshot.session.id);
  expect(restored.snapshot.tasks).toMatchObject([{ id: taskId, state: 'unknown' }]);
  expect(restored.records.find(({ id }) => id === requestId)?.state).toBe('expired');
  expect(restored.inputs).toEqual([]);
  expect(restored.requests).toEqual([]);
  expect((await answer(child, requestId, 'once')).status).toBe(400);
  const late = await f.event(child, { ...identity, type: 'completed', output: result }, 'late');
  expect(late.status).toBe(400);
  expect(await late.json()).toMatchObject({ error: 'Unknown agent sender' });
  await connect(child);
  expect((await submitAgent(child, 'retry-project')).taskId).toBe(taskId);
  expect((await state(child)).snapshot.tasks).toMatchObject([{ id: taskId, state: 'unknown' }]);
  const a = conversationId(restored.snapshot.session.id);
  const outcomes = (await history(child, a)).entries.filter(
    ({ toolEvent }) => toolEvent?.kind === 'agent_result',
  );
  expect(outcomes).toMatchObject([{ taskId, toolEvent: { source: 'worker', state: 'unknown' } }]);
  expect(f.calls).toEqual([f.submission(taskId)]);
}, 15_000);
