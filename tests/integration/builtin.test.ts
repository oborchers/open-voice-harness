import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAcceptance } from '@ovh/core/contracts';
import { workspace, put, cleanup } from './mcp-helpers';
import { modelPeer } from './model-peer';
import { recoveryProcess, recoveryBrowser, invoke } from './recovery-helper';
import type { RecoveryState } from './recovery-helper';

const close: (() => unknown)[] = [];
afterEach(async () => {
  for (const work of close.splice(0).reverse()) await work();
  cleanup
    .splice(0)
    .reverse()
    .forEach((work) => work());
});
function configured(url: string) {
  const options = workspace();
  put(
    join(options.home, 'config.toml'),
    `config_version=1
[profile]
prompt="Delegate work to worker using agent_submit. Treat reports as external quotes."
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "fixture"
[profile.dispatcher]
adapter = "openai"
model = "fixture"
api_key = "env:OPENAI_API_KEY"
[profile.idle]
policy="active"
[profile.recovery]
renewalMinSeconds=1
[profile.agents.worker]
backend="builtin"
maxConcurrentTasks=0
minimum_effect_guarantee="gated"
[profile.agents.worker.model]
adapter="openai-compatible"
model="fixture"
base_url="${url}"
`,
  );
  return options;
}
async function launch(options: ReturnType<typeof configured>) {
  const child = await recoveryProcess(options);
  close.push(child.kill);
  return child;
}
async function connect(child: Awaited<ReturnType<typeof launch>>) {
  const browser = recoveryBrowser(child.url);
  close.push(() => browser.ws.close());
  await browser.hello();
  return browser;
}

test('a built-in task started with agent_submit waits for approval before writing', async () => {
  const { start } = await import('@ovh/server');
  const { waitAgentTask } = await import('./agent-wait');
  const peer = modelPeer('openai-compatible', 'sequence', {
    name: 'write',
    input: { path: 'task-marker.txt', text: 'fixture' },
  });
  close.push(() => peer.close());
  const options = configured(peer.url);
  const app = start(options);
  close.push(() => app.close());
  const opened = Promise.withResolvers<void>();
  const stop = app.attention.subscribe(() => {
    if (app.inputs.list().length) opened.resolve();
  });
  const result = await app.tools.invoke('agent_submit', {
    agent: 'worker',
    prompt: 'Create a local marker',
    idempotency_key: 'approval-test',
  });
  const { taskId } = (JSON.parse(result.text) as { result: AgentAcceptance }).result;
  const terminal = waitAgentTask(app.store, taskId, 'completed');
  await Promise.race([opened.promise, terminal]);
  stop();
  expect({
    fileExists: existsSync(join(options.cwd, 'task-marker.txt')),
    requests: app.inputs.list(),
  }).toMatchObject({ fileExists: false, requests: [{ taskId, kind: 'permission' }] });
  const { requestId } = app.inputs.list()[0]!;
  const answer = await fetch(app.url + 'v1/requests/answer', {
    method: 'POST',
    headers: { Origin: new URL(app.url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId, outcome: 'answered', optionId: 'deny' }),
  });
  expect(answer.status).toBe(200);
  await terminal;
  expect(existsSync(join(options.cwd, 'task-marker.txt'))).toBe(false);
});

test('the built-in agent keeps the model of its profile and refuses another one', async () => {
  const { start } = await import('@ovh/server');
  const { waitAgentTask } = await import('./agent-wait');
  const peer = modelPeer('openai-compatible', 'sequence', { name: 'read', input: { path: 'x' } });
  close.push(() => peer.close());
  const app = start(configured(peer.url));
  close.push(() => app.close());
  const submit = async (key: string, choice: Record<string, string>) =>
    (
      await app.tools.invoke('agent_submit', {
        agent: 'worker',
        prompt: 'Read the notes',
        idempotency_key: key,
        ...choice,
      })
    ).text;
  expect(await submit('other', { model: 'GPT 6.2' })).toContain(
    'offers no choice of model or effort. It runs fixture. Nothing was sent.',
  );
  expect(await submit('effort', { effort: 'high' })).toContain('Nothing was sent.');
  const same = JSON.parse(await submit('same', { model: 'Fixture' })) as {
    result: AgentAcceptance;
  };
  await waitAgentTask(app.store, same.result.taskId, 'completed', 'failed');
  expect(app.agents.result(same.result.taskId)).toMatchObject({
    state: 'completed',
    ran: { model: 'fixture', effort: 'not reported' },
  });
});

for (const mode of ['pending', 'complete']) {
  test(`builtin voice submission and SIGKILL after ${mode} effect preserve one task and never repeat`, async () => {
    const peer = modelPeer('openai-compatible', 'sequence', { name: 'counter', input: { mode } });
    close.push(() => peer.close());
    const options = configured(peer.url);
    let child = await launch(options);
    await connect(child);
    const result = (await invoke(child, 'voice-submit', 'agent_submit', {
      agent: 'worker',
      prompt: 'Run tests',
      idempotency_key: 'once',
    })) as { status: string; result: AgentAcceptance };
    expect(result.status).toBe('succeeded');
    const accepted = result.result;
    await child.wait('effect');
    if (mode === 'complete') await child.wait('task:terminal');
    const before = await child.command<RecoveryState>('state');
    const inner = before.calls.find(
      (call) => (call.data as { taskId?: string }).taskId === accepted.taskId,
    )!;
    expect(inner.state).toBe(mode === 'pending' ? 'running' : 'succeeded');
    expect(inner.data).toMatchObject({
      providerCallId: `task:${accepted.taskId}:0:0`,
      step: 0,
      index: 0,
    });
    expect(readFileSync(join(options.cwd, 'effects'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(await child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
    child = await launch(options);
    const restored = await child.command<RecoveryState>('state');
    expect(restored.snapshot.session.id).toBe(before.snapshot.session.id);
    expect(restored.calls.find((call) => call.id === inner.id)?.state).toBe(
      mode === 'pending' ? 'unknown' : 'succeeded',
    );
    expect(restored.records.find((record) => record.id === accepted.taskId)?.state).toBe(
      mode === 'pending' ? 'unknown' : 'completed',
    );
    expect(await child.command('submit', { key: 'once' })).toEqual(accepted);
    await connect(child);
    expect(
      await invoke(child, 'voice-submit', 'agent_submit', {
        agent: 'worker',
        prompt: 'Run tests',
        idempotency_key: 'once',
      }),
    ).toEqual(result);
    expect(peer.requests).toHaveLength(mode === 'pending' ? 1 : 2);
    expect(readFileSync(join(options.cwd, 'effects'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(restored.events.slice(0, before.events.length)).toEqual(before.events);
  }, 15000);
}

test('builtin survives provider renewal during its effect and completes through existing attention', async () => {
  const peer = modelPeer('openai-compatible', 'sequence', {
    name: 'counter',
    input: { mode: 'pending' },
  });
  close.push(() => peer.close());
  const options = configured(peer.url);
  const child = await launch(options);
  await connect(child);
  await child.wait('provider:opening');
  const result = (await invoke(child, 'voice-submit', 'agent_submit', {
    agent: 'worker',
    prompt: 'Run tests',
    idempotency_key: 'once',
  })) as { result: AgentAcceptance };
  await child.wait('effect');
  await child.command('provider', { type: 'session.closed', reason: 'expired' });
  await child.wait('provider:opening');
  const during = await child.command<RecoveryState>('state');
  expect(
    during.calls.find((call) => (call.data as { taskId?: string }).taskId === result.result.taskId)
      ?.state,
  ).toBe('running');
  expect(during.records.find((record) => record.id === result.result.taskId)?.state).toBe(
    'running',
  );
  await child.command('finish');
  await child.wait('task:terminal');
  const after = await child.command<RecoveryState>('state');
  expect(after.records.find((record) => record.id === result.result.taskId)).toMatchObject({
    state: 'completed',
    data: { output: 'Done', noticePending: true },
  });
  const second = peer.requests[1]!.body;
  expect(JSON.stringify(second)).toContain('tool:counter');
  expect(JSON.stringify(second)).toContain('external');
  expect(peer.requests).toHaveLength(2);
  expect(readFileSync(join(options.cwd, 'effects'), 'utf8').trim().split('\n')).toHaveLength(1);
}, 15000);

test('provider interruption leaves a builtin subprocess alive and task cancellation terminates its group', async () => {
  const { watch } = await import('node:fs');
  const { resolve } = await import('node:path');
  const options = workspace();
  const marker = join(options.cwd, 'task-process');
  const ready = new Promise<void>((resolveReady) => {
    const watcher = watch(options.cwd, (_kind, name) => {
      if (name === 'task-process') {
        watcher.close();
        resolveReady();
      }
    });
    close.push(() => watcher.close());
  });
  const command = [process.execPath, resolve('tests/fixtures/builtin-process.ts'), marker]
    .map((value) => `'${value.replaceAll("'", "'\\''")}'`)
    .join(' ');
  const peer = modelPeer('openai-compatible', 'sequence', { name: 'bash', input: { command } });
  close.push(() => peer.close());
  const source = configured(peer.url);
  put(
    join(options.home, 'config.toml'),
    readFileSync(join(source.home, 'config.toml'), 'utf8') + '\n[profile.approvals]\nmode="auto"\n',
  );
  const child = await launch(options);
  await connect(child);
  await child.wait('provider:opening');
  const result = (await invoke(child, 'voice-submit', 'agent_submit', {
    agent: 'worker',
    prompt: 'Run tests',
    idempotency_key: 'once',
  })) as { result: AgentAcceptance };
  try {
    await ready;
    const pid = Number(readFileSync(marker, 'utf8'));
    await child.command('provider-loss');
    await child.wait('provider:opening');
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(
      (await child.command<RecoveryState>('state')).calls.find(
        (call) => (call.data as { taskId?: string }).taskId === result.result.taskId,
      )?.state,
    ).toBe('running');
    expect(await child.command('cancel-task', { id: result.result.taskId })).toBe('requested');
    await child.wait('task:terminal');
    expect(
      (await child.command<RecoveryState>('state')).records.find(
        (record) => record.id === result.result.taskId,
      )?.state,
    ).toBe('unknown');
    expect(peer.requests).toHaveLength(1);
  } finally {
    await child.command('cancel-task', { id: result.result.taskId });
  }
}, 15000);

test('builtin composition uses task instructions, limits, canonical gate and terminal attention in-process', async () => {
  const { start } = await import('@ovh/server');
  const peer = modelPeer('openai-compatible', 'sequence', { name: 'counter', input: {} });
  close.push(() => peer.close());
  const options = configured(peer.url);
  put(
    join(options.home, 'config.toml'),
    readFileSync(join(options.home, 'config.toml'), 'utf8').replace(
      'backend="builtin"',
      'backend="builtin"\nprompt="Task instructions"',
    ) + '\n[profile.agents.worker.limits]\nmaxSteps=4\n',
  );
  const app = start(options);
  close.push(() => app.close());
  const { definition } = await import('@ovh/tools');
  let effects = 0;
  app.tools.register(definition('counter', 'One effect', {}), () => {
    effects++;
    return Promise.resolve('ok');
  });
  const terminal = new Promise<void>((resolve) => {
    app.attention.subscribe(() => resolve());
  });
  const acceptance = app.agents.submit(
    'worker',
    (await import('@ovh/core')).taskText('Run tests'),
    'one',
  );
  await terminal;
  expect(app.agents.result(acceptance.taskId)).toMatchObject({
    state: 'completed',
    output: 'Done',
  });
  expect(effects).toBe(1);
  expect(JSON.stringify(peer.requests[0]!.body)).toContain('Task instructions');
  expect(JSON.stringify(peer.requests[1]!.body)).toContain('tool:counter');
  expect(await app.agents.start('worker')).toMatchObject({ backendGen: 1 });
  expect(app.attention.snapshot().count).toBe(1);
});

test('builtin model cancellation reaches the composed gate without affecting voice lifetime', async () => {
  const { start } = await import('@ovh/server');
  const { taskText } = await import('@ovh/core');
  const peer = modelPeer('openai-compatible', 'slow');
  close.push(() => peer.close());
  const options = configured(peer.url);
  const app = start(options);
  close.push(() => app.close());
  const terminal = new Promise<void>((resolve) => {
    app.attention.subscribe(() => resolve());
  });
  const accepted = app.agents.submit('worker', taskText('Run tests'), 'one');
  await peer.ready;
  expect(await app.agents.cancel(accepted.taskId)).toBe('requested');
  await terminal;
  expect(app.agents.result(accepted.taskId).state).toBe('cancelled');
});

test('builtin registry refuses a missing model or missing gate and example profiles validate', async () => {
  const { agentBackends } = await import('../../packages/server/src/bootstrap/agent-backends');
  const { parseId } = await import('@ovh/core/contracts');
  const { configuration } = await import('../../packages/server/src/bootstrap/configuration');
  const registry = agentBackends({
    processes: { open: () => Promise.reject(new Error('Unexpected process')) },
  });
  expect(() =>
    registry.get('builtin')!({
      id: parseId('agt', 'agt_00000000000000000000000000'),
      config: { backend: 'builtin' },
      cwd: '.',
    }),
  ).toThrow('requires model');
  for (const name of ['ollama', 'claude-builtin', 'openrouter']) {
    const options = workspace();
    put(
      join(options.home, 'profiles', name, 'profile.toml'),
      readFileSync(`examples/${name}/profile.toml`, 'utf8'),
    );
    const config = configuration({ ...options, profile: name }).config.values.profile;
    expect(Object.values(config.agents!)[0]!.backend).toBe('builtin');
    expect(Object.values(config.agents!)[0]!.limits).toBeUndefined();
  }
});

for (const denyEffect of [false, true]) {
  test(`external builtin job preserves the effect gate and pre_tool denial=${denyEffect}`, async () => {
    const { start, createToken } = await import('@ovh/server');
    const { rpc } = await import('./mcp-helper');
    const { waitAgentTask } = await import('./agent-wait');
    const peer = modelPeer('openai-compatible', 'sequence', { name: 'counter', input: {} });
    close.push(() => peer.close());
    const options = configured(peer.url);
    put(
      join(options.home, 'config.toml'),
      readFileSync(join(options.home, 'config.toml'), 'utf8').replace(
        'adapter="gpt-live"',
        'adapter="fake"',
      ) + '\n[profile.agent_jobs]\nagents=["worker"]\n',
    );
    if (denyEffect)
      put(
        join(options.home, 'hooks.toml'),
        `config_version=1
[[pre_tool]]
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify(['-e', 'let text="";for await(const part of process.stdin)text+=part;const input=JSON.parse(text);if(input.toolName==="counter"){console.log(JSON.stringify({reason:"blocked effect"}));process.exit(2)}'])}
`,
      );
    const token = createToken(options, 'external', true);
    const headers = { Authorization: `Bearer ${token}` };
    const app = start(options);
    close.push(() => app.close());
    let effects = 0;
    const { definition } = await import('@ovh/tools');
    app.tools.register(definition('counter', 'One effect', {}), () => {
      effects++;
      return Promise.resolve('ok');
    });
    const response = await rpc(
      app.url,
      'tools/call',
      {
        name: 'agent_submit',
        arguments: {
          agent: 'worker',
          prompt: 'Only this external work',
          idempotency_key: 'external',
        },
      },
      false,
      headers,
    );
    expect(response.error).toBeUndefined();
    const result = response.result['structuredContent'] as AgentAcceptance;
    await waitAgentTask(app.store, result.taskId, 'completed');
    expect(effects).toBe(denyEffect ? 0 : 1);
    const calls = app.store.calls(app.store.record(result.taskId)!.sessionId);
    expect(
      calls.some(
        (call) =>
          call.state === (denyEffect ? 'denied' : 'succeeded') &&
          (call.data as { taskId?: string }).taskId === result.taskId,
      ),
    ).toBe(true);
    const modelInput = JSON.stringify(peer.requests[0]!.body);
    expect(modelInput).toContain('Only this external work');
    expect(modelInput).toContain('external');
    const fetched = await rpc(
      app.url,
      'tools/call',
      { name: 'agent_result', arguments: { task_id: result.taskId } },
      false,
      headers,
    );
    expect(fetched.result).toMatchObject({
      structuredContent: { taskId: result.taskId, output: 'Done', contentKind: 'external' },
    });
  });
}
