import { previousMessageRouting } from '../fixtures/message-access';
import { fitsAppend, preloadTokenizer } from '../../packages/live/src/gpt-injection';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { AttentionItem, MessageView, AgentAcceptance, CallStatus } from '@ovh/core/contracts';
import { rpc } from './mcp-helper';
import { httpPeer, cleanup as mcpCleanup } from './mcp-helpers';
import { recoveryProcess, recoveryBrowser, invoke } from './recovery-helper';
import type { RecoveryProcess, RecoveryState } from './recovery-helper';

// Bundle once outside the test deadlines instead of resolving and transpiling the
// server dependency graph on every restart. Keep real processes and durable I/O.
let runtimeEntry: string | undefined;
let runtimeDirectory: string | undefined;
beforeAll(async () => {
  // Negative controls must still load source modules through their mutation plugin.
  if (process.env['OVH_RECOVERY_MUTATION']) return;
  // Keep the bundle below the checkout so webRoot still finds the built assets.
  runtimeDirectory = mkdtempSync(join(resolve('dist'), 'recovery-runtime-'));
  const build = await Bun.build({
    entrypoints: ['tests/integration/recovery-runtime.ts'],
    outdir: runtimeDirectory,
    target: 'bun',
  });
  if (!build.success) throw new AggregateError(build.logs, 'Recovery runtime bundle failed');
  runtimeEntry = build.outputs[0]!.path;
});
afterAll(() => {
  if (runtimeDirectory) rmSync(runtimeDirectory, { force: true, recursive: true });
});

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  mcpCleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});
function setup(extra = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-recovery-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt="Recovery test"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "test-backend"
transport = "websocket"
[profile.dispatcher]
adapter = "openai"
model = "test-backend"
api_key = "env:OPENAI_API_KEY"
[profile.idle]
policy="active"
[profile.recovery]
renewalMinSeconds=1
${extra}`,
  );
  previousMessageRouting({ cwd, home });
  return { cwd, home, port: 0 };
}
async function launch(options: ReturnType<typeof setup>) {
  const child = await recoveryProcess(options, runtimeEntry ? { entry: runtimeEntry } : {});
  cleanup.push(child.kill);
  return child;
}
async function connect(child: RecoveryProcess) {
  const browser = recoveryBrowser(child.url);
  cleanup.push(() => browser.ws.close());
  await browser.hello();
  return browser;
}
const state = (child: RecoveryProcess) => child.command<RecoveryState>('state');
const effects = (cwd: string, file = 'effects') =>
  readFileSync(join(cwd, file), 'utf8').trim().split('\n');

test('resume-only keeps the call ID after the server process is killed', async () => {
  const options = setup();
  const first = await launch(options);
  const browser = recoveryBrowser(first.url);
  const welcome = await browser.hello();
  const status = async (url: string) =>
    ((await (await fetch(new URL('/v1/call', url))).json()) as CallStatus).call;
  const prior = (await status(first.url))!;
  expect(await first.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  await browser.closed;

  const restarted = await launch(options);
  const recovered = recoveryBrowser(restarted.url);
  cleanup.push(() => recovered.ws.close());
  expect(await recovered.hello(welcome.resumeToken, true)).toMatchObject({ resumed: true });
  expect(await status(restarted.url)).toMatchObject({
    id: prior.id,
    conversationId: prior.conversationId,
    state: 'ready',
  });
});

for (const mode of ['pending', 'complete']) {
  test(`SIGKILL at ${mode} tool effect reopens the journal without repeating the effect`, async () => {
    const options = setup();
    let child = await launch(options);
    await connect(child);
    if (mode === 'pending') {
      await child.command('call', { id: 'once', name: 'counter', input: { mode } });
      await child.wait('effect');
    } else
      expect(await invoke(child, 'once', 'counter', { mode })).toMatchObject({
        status: 'succeeded',
      });
    const before = await state(child);
    expect(before.calls).toHaveLength(1);
    expect(before.calls[0]!.state).toBe(mode === 'pending' ? 'running' : 'succeeded');
    expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
    child = await launch(options);
    const recovered = await state(child);
    expect(recovered.snapshot.session.id).toBe(before.snapshot.session.id);
    expect(recovered.calls[0]!.id).toBe(before.calls[0]!.id);
    expect(recovered.calls[0]!.state).toBe(mode === 'pending' ? 'unknown' : 'succeeded');
    expect(recovered.events.slice(0, before.events.length)).toEqual(before.events);
    await connect(child);
    expect(await invoke(child, 'once', 'counter', { mode })).toMatchObject({
      status: mode === 'pending' ? 'unknown' : 'succeeded',
    });
    expect(effects(options.cwd)).toHaveLength(1);
    expect((await state(child)).calls).toHaveLength(1);
    // Recovery must leave new work usable, rather than suppressing all dispatch.
    expect(await invoke(child, 'new', 'counter', { mode: 'complete' })).toMatchObject({
      status: 'succeeded',
    });
    expect(effects(options.cwd)).toHaveLength(2);
  });
}

test('SIGKILL preserves notify delivery uncertainty, Tasks ask identity and one committed answer', async () => {
  const options = setup();
  let child = await launch(options);
  const notifyInput = {
    sender: 'worker',
    priority: 'pause',
    text: 'Result',
    idempotency_key: 'notify',
  };
  const notification = (
    await rpc(child.url, 'tools/call', { name: 'notify', arguments: notifyInput }, false)
  ).result['structuredContent'] as MessageView;
  const question = { sender: 'worker', question: 'Which branch?', idempotency_key: 'ask' };
  const accepted = await rpc(child.url, 'tools/call', { name: 'ask', arguments: question });
  const id = accepted.result['taskId'] as string;
  const attempt = await child.command<AttentionItem>('take', { priority: 'pause' });
  expect(attempt.envelope.text).toContain(notification.message.id);
  await child.command('settle', { id: attempt.attemptId, receipt: { outcome: 'accepted' } });
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  child = await launch(options);
  const restored = await state(child);
  expect(restored.records.find((r) => r.id === attempt.attemptId)?.state).toBe('uncertain');
  expect(restored.records.find((r) => r.id === notification.message.id)?.state).toBe('uncertain');
  expect(
    (await rpc(child.url, 'tools/call', { name: 'ask', arguments: question })).result['taskId'],
  ).toBe(id);
  expect((await rpc(child.url, 'tasks/get', { taskId: id })).result['status']).toBe('working');
  expect(restored.inputs).toHaveLength(1);
  // An old acceptance cannot turn an uncertain spoken attempt into heard.
  await child.command('settle', { id: attempt.attemptId, receipt: { outcome: 'accepted' } });
  expect((await state(child)).records.find((r) => r.id === notification.message.id)?.state).toBe(
    'uncertain',
  );
  const questionDelivery = await child.command<AttentionItem>('take', { priority: 'pause' });
  expect(questionDelivery.attemptId).not.toBe(attempt.attemptId);
  expect(questionDelivery.envelope.text).toContain('Which branch?');
  await child.command('settle', {
    id: questionDelivery.attemptId,
    receipt: { outcome: 'accepted' },
  });
  await child.command('settle', {
    id: questionDelivery.attemptId,
    receipt: {
      outcome: 'attributed',
      evidence: {
        accepted: true,
        attribution: 'observed',
        endConfirmed: true,
        deviceKnown: true,
        uninterrupted: true,
        segment: 7,
        start: 0,
        end: 100,
        rendered: 100,
      },
    },
  });
  await child.command('settle', {
    id: questionDelivery.attemptId,
    receipt: {
      outcome: 'played',
      progress: {
        clientGen: 0,
        providerGen: 0,
        playbackEpoch: 0,
        segment: 7,
        received: 100,
        rendered: 100,
        discarded: 0,
        missing: 0,
        concealed: 0,
        state: 'running',
        status: 'uncertain',
        positionConfidence: 'exact',
        samplePosition: 100,
        evidence: {
          attribution: 'observed',
          endConfirmed: true,
          deviceKnown: true,
          uninterrupted: true,
        },
      },
    },
  });
  expect((await state(child)).records.find((r) => r.id === notification.message.id)?.state).toBe(
    'uncertain',
  );
  await child.command('answer', { id, text: 'main' });
  const answered = await state(child);
  expect(answered.inputs).toHaveLength(0);
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  child = await launch(options);
  const completed = await rpc(child.url, 'tasks/get', { taskId: id });
  expect(completed.result).toMatchObject({
    status: 'completed',
    result: { structuredContent: { details: { answer: { text: 'main' } } } },
  });
  await child.command('answer', { id, text: 'different retry' });
  expect((await rpc(child.url, 'tasks/get', { taskId: id })).result).toEqual(completed.result);
  expect(
    (await rpc(child.url, 'tools/call', { name: 'notify', arguments: notifyInput }, false)).result,
  ).toMatchObject({ structuredContent: { message: { id: notification.message.id } } });
  const final = await state(child);
  expect(final.records.find((r) => r.id === notification.message.id)?.state).toBe('uncertain');
  expect(final.records.filter((r) => r.id.startsWith('att_') && r.state === 'heard')).toHaveLength(
    1,
  );
  expect(await child.command('take', { priority: 'pause' })).toBeNull();
  expect(final.records.filter((r) => r.id.startsWith('msg_'))).toHaveLength(2);
  expect(
    final.events.filter(
      (e) => e.refs.includes(id) && (e.data as { state?: string }).state === 'answered',
    ),
  ).toHaveLength(1);
});

test('SIGKILL after agent submission and answer forwarding preserves the answer without repeating either effect', async () => {
  const options = setup('[profile.agents.worker]\nbackend="checkpoint"\n');
  let child = await launch(options);
  const accepted = await child.command<AgentAcceptance>('submit', { key: 'agent-once' });
  await child.wait('agent:submitted');
  const before = await state(child);
  expect(before.snapshot.tasks[0]?.state).toBe('waiting_input');
  const requestId = before.inputs[0]!.requestId;
  // Lose the HTTP response after the backend has accepted the answer.
  const controller = new AbortController();
  const answer = fetch(child.url + 'v1/requests/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId, outcome: 'answered', text: 'main' }),
    signal: controller.signal,
  }).catch(() => undefined);
  await child.wait('agent:answered');
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  controller.abort();
  await answer;
  child = await launch(options);
  const restored = await state(child);
  expect(restored.snapshot.tasks[0]).toMatchObject({ id: accepted.taskId, state: 'unknown' });
  expect(restored.records.find((r) => r.id === requestId)?.state).toBe('resolved');
  expect(restored.inputs).toHaveLength(0);
  expect(await child.command('submit', { key: 'agent-once' })).toEqual(accepted);
  expect(
    (
      await fetch(child.url + 'v1/requests/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId, outcome: 'answered', text: 'main' }),
      })
    ).status,
  ).toBe(400);
  expect(effects(options.cwd, 'agent-effects')).toEqual(['agent-once']);
  expect(effects(options.cwd, 'agent-answers')).toHaveLength(1);
  expect((await state(child)).snapshot.tasks).toHaveLength(1);
});

test('SIGKILL during outbound MCP effect never retries the uncertain remote call', async () => {
  let began!: () => void;
  let release!: () => void;
  const called = new Promise<void>((resolve) => {
    began = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  cleanup.push(() => release());
  const remote = httpPeer({ callGate: gate, onCall: () => began() });
  const options = setup();
  writeFileSync(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"\n`,
  );
  let child = await launch(options);
  await connect(child);
  expect(await invoke(child, 'discover', 'mcp_discover', { server: 'remote' })).toMatchObject({
    status: 'succeeded',
  });
  const input = { name: 'remote__echo', arguments: '{"text":"one effect"}' };
  await child.command('call', { id: 'remote-effect', name: 'mcp_call', input });
  await called;
  expect((await state(child)).calls.at(-1)?.state).toBe('running');
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  release();
  child = await launch(options);
  await connect(child);
  expect(await invoke(child, 'remote-effect', 'mcp_call', input)).toMatchObject({
    status: 'unknown',
  });
  expect(remote.counts.call).toBe(1);
  expect(await invoke(child, 'discover-new', 'mcp_discover', { server: 'remote' })).toMatchObject({
    status: 'succeeded',
  });
  expect(await invoke(child, 'remote-new', 'mcp_call', input)).toMatchObject({
    status: 'succeeded',
  });
  expect(remote.counts.call).toBe(2);
});

for (const interruption of ['client', 'provider']) {
  test(`${interruption} loss with an active tool keeps agents and Tasks, fences stale output and performs one effect`, async () => {
    const options = setup('[profile.agents.worker]\nbackend="checkpoint"\n');
    const child = await launch(options);
    let browser = recoveryBrowser(child.url);
    cleanup.push(() => browser.ws.close());
    const welcome = await browser.hello();
    await child.command('call', { id: 'pending', name: 'counter', input: { mode: 'pending' } });
    await child.wait('effect');
    const task = await child.command<AgentAcceptance>('submit', { key: 'survive' });
    await child.wait('agent:submitted');
    const ask = await rpc(child.url, 'tools/call', {
      name: 'ask',
      arguments: { sender: 'agent', question: 'Choose', idempotency_key: 'survive' },
    });
    const before = await state(child);
    if (interruption === 'client') {
      browser.ws.close();
      await browser.closed;
      browser = recoveryBrowser(child.url);
      cleanup.push(() => browser.ws.close());
      const resumed = await browser.hello(welcome.resumeToken);
      expect(resumed.providerGen).toBe(welcome.providerGen);
      expect(resumed.clientGen).toBeGreaterThan(welcome.clientGen);
      expect((await state(child)).calls[0]?.state).toBe('running');
    } else {
      await child.command('provider-loss');
      await browser.until('ready');
      expect((await state(child)).snapshot.session.providerGen).toBeGreaterThan(
        welcome.providerGen,
      );
      // A late completed function from the old provider socket must not reach dispatch.
      await child.command('provider', {
        connection: 0,
        type: 'response.event',
        delegation_id: 'old',
        event: {
          type: 'response.output_item.done',
          response_id: 'response_stale',
          item: {
            type: 'function_call',
            call_id: 'stale',
            name: 'counter',
            arguments: '{"mode":"complete"}',
          },
        },
      });
      expect((await state(child)).calls[0]?.state).toBe('unknown');
    }
    await child.command('finish');
    if (interruption === 'client') await child.wait('result:pending');
    const recovered = await state(child);
    expect(recovered.snapshot.tasks).toEqual(before.snapshot.tasks);
    expect(recovered.snapshot.requests).toEqual(before.snapshot.requests);
    expect(
      recovered.records.filter(
        (r) => before.records.some((prior) => prior.id === r.id) && r.id.startsWith('msg_'),
      ),
    ).toEqual(before.records.filter((r) => r.id.startsWith('msg_')));
    expect(recovered.calls).toHaveLength(1);
    expect(recovered.requests.filter((r) => r['type'] === 'response.item.create')).toHaveLength(
      interruption === 'client' ? 1 : 0,
    );
    expect(
      (await rpc(child.url, 'tasks/get', { taskId: ask.result['taskId'] })).result['status'],
    ).toBe('working');
    expect(await child.command('submit', { key: 'survive' })).toEqual(task);
    expect(effects(options.cwd)).toHaveLength(1);
    expect(effects(options.cwd, 'agent-effects')).toHaveLength(1);
  });
}

test('periodic state refreshes active calls, agents, notify and Tasks asks without executing or answering them', async () => {
  const options = setup(
    'refreshIntervalSeconds=1\n[profile.agents.worker]\nbackend="checkpoint"\n',
  );
  const child = await launch(options);
  await connect(child);
  await child.command('call', { id: 'pending', name: 'counter', input: { mode: 'pending' } });
  await child.wait('effect');
  const task = await child.command<AgentAcceptance>('submit', { key: 'pressure' });
  await child.wait('agent:submitted');
  const notify = await rpc(child.url, 'tools/call', {
    name: 'notify',
    arguments: {
      sender: 'agent',
      text: 'Ready',
      priority: 'pause',
      idempotency_key: 'pressure-notify',
    },
  });
  const ask = await rpc(child.url, 'tools/call', {
    name: 'ask',
    arguments: { sender: 'agent', question: 'Choose', idempotency_key: 'pressure-ask' },
  });
  const before = await state(child);
  await child.command('provider', {
    type: 'session.usage.updated',
    context_window: { usage_ratio: 0.95 },
  });
  await Bun.sleep(1250);
  const after = await state(child);
  const parts = after.requests
    .slice(before.requests.length)
    .filter((r) => r['type'] === 'session.thinking.append')
    .map((r) => {
      const envelope = JSON.parse(String(r['content'])) as {
        external: { text: string; kind: string };
      };
      expect(envelope.external.kind).toBe('state');
      return envelope.external.text;
    });
  expect(parts.length).toBeGreaterThan(0);
  const refreshed = JSON.parse(parts.join('')) as {
    tasks: { id: string }[];
    requests: unknown[];
    messages: { id: string }[];
    calls: { id: string }[];
  };
  expect(refreshed.tasks.map((t) => t.id)).toEqual([task.taskId]);
  expect(refreshed.requests).toHaveLength(2);
  expect(refreshed.messages.map((m) => m.id).sort()).toEqual(
    [String(notify.result['taskId']), String(ask.result['taskId'])].sort(),
  );
  expect(refreshed.calls.map((c) => c.id)).toEqual(before.calls.map((c) => c.id));
  expect(after.records).toEqual(before.records);
  expect(after.snapshot.session.providerGen).toBe(before.snapshot.session.providerGen);
  expect(after.requests.filter((r) => r['type'] === 'session.start')).toHaveLength(1);
  expect(after.requests.filter((r) => r['type'] === 'response.item.create')).toHaveLength(0);
  await child.command('provider', {
    type: 'session.usage.updated',
    context_window: { usage_ratio: 0.96 },
  });
  expect((await state(child)).requests).toEqual(after.requests);
  expect(effects(options.cwd)).toHaveLength(1);
  expect(effects(options.cwd, 'agent-effects')).toHaveLength(1);
  expect(
    (await rpc(child.url, 'tasks/get', { taskId: ask.result['taskId'] })).result['status'],
  ).toBe('working');
});

test('context pressure bridges compacted conversation silently without replacing the provider', async () => {
  const options = setup();
  const child = await launch(options);
  await connect(child);
  await child.command('summary-append', {
    text: 'openPoints: Ask Ada for approval.\nnumbers: 42 servers\nWe discussed the migration. Current status: awaiting approval.',
  });
  await child.command('summary-start');
  await child.command('summary-run');
  await child.wait('summary:updated');
  const before = await state(child);
  await child.command('provider', {
    type: 'session.usage.updated',
    context_window: { usage_ratio: 0.85 },
  });
  await Bun.sleep(750);
  const after = await state(child);
  expect(after.events.filter((event) => event.type === 'context.bridge')).toHaveLength(1);
  preloadTokenizer();
  const parts = after.requests
    .slice(before.requests.length)
    .filter((request) => request['type'] === 'session.thinking.append')
    .map((request) => {
      const envelope = JSON.parse(String(request['content'])) as {
        external: { text: string; kind: string };
      };
      expect(envelope.external.kind).toBe('internal');
      expect(fitsAppend(String(request['content']))).toBe(true);
      return envelope.external.text;
    });
  expect(parts.join('')).toContain('Ask Ada for approval.');
  expect(parts.join('')).toContain('42 servers');
  expect(parts.join('')).toContain('Current status');
  expect(after.snapshot.session.providerGen).toBe(before.snapshot.session.providerGen);
  expect(after.requests.filter((request) => request['type'] === 'session.start')).toHaveLength(1);
  expect(after.requests.some((request) => request['type'] === 'session.commentary.append')).toBe(
    false,
  );
  await child.command('provider', {
    type: 'session.usage.updated',
    context_window: { usage_ratio: 0.99 },
  });
  await Bun.sleep(300);
  expect((await state(child)).requests).toEqual(after.requests);
});

for (const checkpoint of ['closed', 'waking']) {
  test(`SIGKILL while idle provider is ${checkpoint} restores history and completed effects once`, async () => {
    const options = setup();
    const config = join(options.home, 'config.toml');
    writeFileSync(
      config,
      readFileSync(config, 'utf8').replace(
        'policy="active"',
        'policy="auto"\ncloseAfterSeconds=1\nwakeMinSeconds=0',
      ),
    );
    let child = await launch(options);
    const browser = await connect(child);
    await child.command('provider', {
      type: 'session.input_transcript.delta',
      delta: 'Remember this before idle',
    });
    expect(await invoke(child, 'done', 'counter', { mode: 'complete' })).toMatchObject({
      status: 'succeeded',
    });
    await browser.until('connection', 'closed');
    if (checkpoint === 'waking') {
      await child.wait('provider:opening'); // Initial opening, already acknowledged.
      await child.command('hold-ready');
      const current = (await state(child)).snapshot.session;
      browser.ws.send(
        JSON.stringify({
          type: 'power',
          state: 'wake',
          clientGen: current.clientGen,
          providerGen: current.providerGen,
          playbackEpoch: current.playbackEpoch,
        }),
      );
      await child.wait('provider:opening'); // New session is reserved, but not ready.
      await browser.until('connection', 'waking');
    }
    const before = await state(child);
    expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
    child = await launch(options);
    await connect(child);
    const recovered = await state(child);
    expect(recovered.snapshot.session.providerGen).toBeGreaterThan(
      before.snapshot.session.providerGen,
    );
    expect(recovered.calls).toEqual(before.calls);
    const startup = recovered.requests.find((r) => r['type'] === 'session.start');
    expect(JSON.stringify(startup)).toContain('Remember this before idle');
    expect(await invoke(child, 'done', 'counter', { mode: 'complete' })).toMatchObject({
      status: 'succeeded',
    });
    expect(effects(options.cwd)).toHaveLength(1);
  });
}

test('outbound MCP transport loss after the remote effect returns one failure and never retries it', async () => {
  let began!: () => void;
  let release!: () => void;
  const called = new Promise<void>((resolve) => {
    began = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  cleanup.push(() => release());
  const remote = httpPeer({ callGate: gate, onCall: () => began() });
  const options = setup();
  writeFileSync(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"\ntimeout_ms=500\n`,
  );
  const child = await launch(options);
  const browser = await connect(child);
  await invoke(child, 'discover', 'mcp_discover', { server: 'remote' });
  const input = { name: 'remote__echo', arguments: '{"text":"effect before loss"}' };
  const result = invoke(child, 'lost', 'mcp_call', input);
  await called;
  void remote.stop();
  release();
  const failed = await result;
  expect(failed.status).toBe('unknown');
  await child.command('call', { id: 'lost', name: 'mcp_call', input });
  expect(
    (await state(child)).requests.filter((r) => r['type'] === 'response.item.create'),
  ).toHaveLength(2);
  await child.command('provider', {
    type: 'session.input_transcript.delta',
    delta: 'Recent speech before the voice connection broke',
  });
  await child.command('provider-loss');
  await browser.until('ready');
  expect(await invoke(child, 'lost', 'mcp_call', input)).toEqual(failed);
  expect(remote.counts.call).toBe(1);
  expect((await state(child)).calls.at(-1)?.state).toBe('unknown');
});

test('SIGKILL with an unanswered agent request makes the task unknown and expires the orphaned request', async () => {
  const options = setup('[profile.agents.worker]\nbackend="checkpoint"\n');
  let child = await launch(options);
  const task = await child.command<AgentAcceptance>('submit', { key: 'unanswered' });
  await child.wait('agent:submitted');
  const before = await state(child);
  expect(before.inputs).toHaveLength(1);
  const request = before.inputs[0]!;
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  child = await launch(options);
  const recovered = await state(child);
  expect(recovered.snapshot.tasks[0]).toMatchObject({ id: task.taskId, state: 'unknown' });
  expect(recovered.records.find((r) => r.id === request.requestId)?.state).toBe('expired');
  expect(recovered.inputs).toHaveLength(0);
  expect(await child.command('submit', { key: 'unanswered' })).toEqual(task);
  expect(effects(options.cwd, 'agent-effects')).toEqual(['unanswered']);
});

test('SIGKILL after agent completion retains the terminal result and one announcement identity', async () => {
  const options = setup('[profile.agents.worker]\nbackend="checkpoint"\n');
  let child = await launch(options);
  const accepted = await child.command<AgentAcceptance>('submit', { key: 'completed' });
  await child.wait('agent:submitted');
  await child.command('complete-agent');
  const attempt = await child.command<AttentionItem>('take', { priority: 'pause' });
  const before = await state(child);
  const notice = before.records.find((r) => r.id.startsWith('msg_'))!;
  expect(before.records.find((r) => r.id === accepted.taskId)).toMatchObject({
    state: 'completed',
    data: { output: 'Durable completed agent result' },
  });
  expect(before.inputs).toHaveLength(0);
  expect(JSON.parse(attempt.envelope.text)).toMatchObject({
    taskId: accepted.taskId,
    state: 'completed',
  });
  expect(attempt.envelope.text).not.toContain('Durable completed agent result');
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  child = await launch(options);
  const restored = await state(child);
  expect(restored.records.find((r) => r.id === accepted.taskId)).toEqual(
    before.records.find((r) => r.id === accepted.taskId),
  );
  expect(restored.records.find((record) => record.id === notice.id)?.state).toBe('uncertain');
  expect(restored.records.filter((record) => record.id.startsWith('att_'))).toHaveLength(1);
  expect(await child.command('take', { priority: 'pause' })).toBeNull();
  expect((await state(child)).records.filter((r) => r.id.startsWith('msg_'))).toHaveLength(1);
  expect(await child.command('submit', { key: 'completed' })).toEqual(accepted);
  expect(effects(options.cwd, 'agent-effects')).toEqual(['completed']);
});

function summaryAccounting(options: ReturnType<typeof setup>) {
  const db = new Database(join(options.home, 'state/runtime.sqlite'), { readonly: true });
  try {
    return {
      charges: db.query('SELECT id,usd FROM summary_charges ORDER BY id').all() as {
        id: number;
        usd: number;
      }[],
    };
  } finally {
    db.close();
  }
}
for (const checkpoint of ['journal', 'reserved', 'saved']) {
  test(`SIGKILL at summary ${checkpoint} checkpoint retains cursor and one conservative reservation`, async () => {
    const options = setup();
    let child = await launch(options);
    await child.command('summary-append', {
      text: 'decisions: Keep PostgreSQL.\nopenPoints: Who owns it?',
    });
    const journal = (await state(child)).conversation;
    const through = journal.pending.at(-1)!.sequence;
    expect(journal.memory.through).toBe(0);
    let run: Promise<unknown> | undefined;
    if (checkpoint !== 'journal') {
      await child.command('summary-start', {
        hold: checkpoint === 'reserved',
        afterSave: checkpoint === 'saved',
      });
      run = child.command('summary-run').catch(() => undefined);
      await child.wait(checkpoint === 'reserved' ? 'summary:requested' : 'summary:saved');
      expect(summaryAccounting(options).charges).toHaveLength(1);
      expect(summaryAccounting(options).charges[0]!.usd).toBe(0.01);
    } else expect(summaryAccounting(options).charges).toHaveLength(0);
    expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
    await run;
    child = await launch(options);
    const restored = (await state(child)).conversation;
    expect(restored.memory.through).toBe(checkpoint === 'saved' ? through : 0);
    expect(restored.pending).toEqual(checkpoint === 'saved' ? [] : journal.pending);
    if (checkpoint === 'saved')
      expect(JSON.stringify(restored.memory.summary)).toContain('Keep PostgreSQL.');
    const reservedBefore = summaryAccounting(options).charges;
    await child.command('summary-start');
    await child.command('summary-run');
    if (checkpoint === 'journal') {
      await child.wait('summary:requested');
      await child.wait('summary:updated');
      const completed = (await state(child)).conversation;
      expect(completed.memory.through).toBe(through);
      expect(JSON.stringify(completed.memory.summary)).toContain('Keep PostgreSQL.');
      expect(completed.pending).toHaveLength(0);
      expect(summaryAccounting(options).charges).toHaveLength(1);
      expect(summaryAccounting(options).charges[0]!.usd).toBe(0.004);
      expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
      child = await launch(options);
      expect((await state(child)).conversation).toEqual(completed);
      await child.command('summary-start');
      await child.command('summary-run');
      expect(summaryAccounting(options).charges).toHaveLength(1);
      expect(summaryAccounting(options).charges[0]!.usd).toBe(0.004);
    } else {
      expect(summaryAccounting(options).charges).toEqual(reservedBefore);
      if (checkpoint === 'reserved') {
        expect(
          (await state(child)).events.filter((event) => event.type === 'summary.budget_exhausted'),
        ).toHaveLength(1);
        expect((await state(child)).conversation.pending).toEqual(journal.pending);
      }
    }
    expect(effects(options.cwd, 'summary-effects')).toEqual([`summary_input_${through}`]);
    // SQLite's AUTOINCREMENT cursor must not reuse a summarized/deleted sequence.
    await child.command('summary-append', { text: 'decisions: A later decision.' });
    expect((await state(child)).conversation.pending.at(-1)!.sequence).toBeGreaterThan(through);
  });
}

test('SIGKILL after call journal commit but before the effect starts never executes the prepared call', async () => {
  const options = setup();
  let child = await launch(options);
  await connect(child);
  await child.command('hold-before-effect');
  const requested = child
    .command('call', { id: 'prepared', name: 'counter', input: { mode: 'complete' } })
    .catch(() => undefined);
  const prepared = await child.wait<{ id: string }>('call:prepared');
  expect(existsSync(join(options.cwd, 'effects'))).toBe(false);
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  await requested;
  child = await launch(options);
  expect((await state(child)).calls).toMatchObject([{ id: prepared.id, state: 'cancelled' }]);
  await connect(child);
  expect(await invoke(child, 'prepared', 'counter', { mode: 'complete' })).toMatchObject({
    status: 'cancelled',
  });
  expect(existsSync(join(options.cwd, 'effects'))).toBe(false);
  expect(await invoke(child, 'new-after-prepared', 'counter', { mode: 'complete' })).toMatchObject({
    status: 'succeeded',
  });
  expect(effects(options.cwd)).toHaveLength(1);
});

test('SIGKILL restores two parallel ACP tasks and a queued task as unknown without spawning or resubmitting', async () => {
  const options = setup(`[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-pool-peer.mjs'), 'acp-effects'])}
maxConcurrentTasks=2
`);
  let child = await launch(options);
  const accepted: AgentAcceptance[] = [];
  for (const key of ['first', 'second', 'queued']) {
    const task = await child.command<AgentAcceptance>('submit', { key });
    accepted.push(task);
    for (;;) {
      const record = await child.wait<{ id: string; state: string }>('task:changed');
      if (
        record.id === task.taskId &&
        record.state === (key === 'queued' ? 'queued' : 'waiting_input')
      )
        break;
    }
  }
  const before = await state(child);
  expect(before.snapshot.tasks.map((task) => task.state).sort()).toEqual([
    'queued',
    'waiting_input',
    'waiting_input',
  ]);
  expect(before.inputs).toHaveLength(2);
  const proof = effects(options.cwd, 'acp-effects');
  expect(
    proof
      .map((line) => JSON.parse(line) as { type: string })
      .filter((item) => item.type === 'process'),
  ).toHaveLength(2);
  expect(
    proof
      .map((line) => JSON.parse(line) as { type: string })
      .filter((item) => item.type === 'prompt'),
  ).toHaveLength(2);
  expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
  child = await launch(options);
  const restored = await state(child);
  expect(restored.snapshot.tasks).toHaveLength(3);
  for (const task of before.snapshot.tasks) {
    expect(restored.snapshot.tasks.find((item) => item.id === task.id)).toMatchObject({
      id: task.id,
      state: 'unknown',
      data: { taskGeneration: task.data['taskGeneration'] },
    });
  }
  expect(restored.inputs).toHaveLength(0);
  for (const [index, key] of ['first', 'second', 'queued'].entries()) {
    expect(await child.command('submit', { key })).toEqual(accepted[index]);
  }
  expect(effects(options.cwd, 'acp-effects')).toEqual(proof);
  expect((await state(child)).snapshot.tasks).toHaveLength(3);
});
