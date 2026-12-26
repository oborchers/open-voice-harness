import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyTransition, createToken, previewTransition } from '@ovh/server';
import type {
  AgentCheck,
  CapabilitySettings,
  ExternalEnvelope,
  LiveSettings,
  JsonValue,
} from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';

const capabilities = '/v1/settings/capabilities';
const selection = '/v1/settings/agent-target';
const connection = '/v1/settings/agent-check';

function fixture(root: string) {
  const usual = join(root, 'usual');
  const chosen = join(root, 'chosen');
  const profile = join(root, 'profiles/test');
  for (const dir of [usual, chosen, profile]) mkdirSync(dir, { recursive: true });
  const options = { home: root, cwd: root, port: 0 };
  writeFileSync(
    join(profile, 'profile.toml'),
    `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="test-backend"
[profile.tools]
enabled=["agent_list","agent_submit","status","answer","agent_cancel"]
[profile.agent_jobs]
agents=["relay"]
[profile.agents.worker]
backend="acp"
command="fixture-agent"
cwd=${JSON.stringify(usual)}
[profile.agents.relay]
backend="external-mcp"
sessionRef="fixture-session"
[profile.agents.relay.operations]
submit="fixture__submit"
status="fixture__status"
steer="fixture__steer"
`,
  );
  const proposal = previewTransition({ ...options, profile: 'test' });
  const plan = /ovh migrate apply ([a-z0-9_-]+\.[0-9a-f]{64})/i.exec(proposal)?.[1];
  expect(plan).toBeDefined();
  expect(applyTransition(options, plan!)).toContain('imported');
  const token = createToken(options, 'outside', true);
  return { options, usual, chosen, token };
}

function localPeers() {
  const methods: { name: string; folder: string }[] = [];
  const external: string[] = [];
  const prompted = Promise.withResolvers<void>();
  let closes = 0;
  let offline = false;
  const agents: NonNullable<NonNullable<Parameters<typeof startTestRuntime>[1]>['agents']> = {
    processes: {
      open: (launch, events) => {
        if (offline) return Promise.reject(new Error('fixture launcher unavailable'));
        return Promise.resolve({
          close: () => {
            closes++;
          },
          send(line) {
            const { id, method } = JSON.parse(line) as { id: string; method: string };
            methods.push({ name: method, folder: launch.cwd });
            if (method === 'session/prompt') prompted.resolve();
            const results: Record<string, JsonValue> = {
              initialize: { protocolVersion: 1 },
              'session/new': { sessionId: 'local-peer' },
              'session/prompt': { stopReason: 'end_turn' },
            };
            events.line(JSON.stringify({ id, result: results[method] }));
          },
        });
      },
    },
    mcp: {
      invoke(name) {
        external.push(name);
        return Promise.resolve({
          state: name === 'fixture__submit' ? 'accepted' : 'running',
          sessionId: 'fixture-session',
        });
      },
    },
  };
  return {
    methods,
    external,
    agents,
    prompted: prompted.promise,
    closes: () => closes,
    offline: (value: boolean) => {
      offline = value;
    },
  };
}

function voicePeer() {
  const transport = provider();
  let calls = 0;
  const submit = async (agent: string | null, workingFolder?: string) => {
    const id = `agent-${++calls}`;
    const output = transport.result(id);
    transport.call(id, 'agent_submit', {
      agent,
      prompt: 'Report the folder',
      idempotency_key: id,
      working_folder: workingFolder ?? null,
    });
    const value = JSON.parse((await output).item.output) as { external: ExternalEnvelope };
    return JSON.parse(value.external.text) as { status: string; result: JsonValue };
  };
  return {
    liveSockets: transport.factory,
    instructions: () => {
      const start = transport.requests.find(({ type }) => type === 'session.start')!;
      const session = start['session'] as { delegation: { responses: { instructions: string } } };
      return session.delegation.responses.instructions;
    },
    submit,
  };
}

async function listed(runtime: ReturnType<typeof startTestRuntime>) {
  const output = await runtime.tools.invoke('agent_list', {});
  return (JSON.parse(output.text) as { result: JsonValue }).result;
}

type Request = ReturnType<typeof requests>;
function requests(url: string) {
  return async (path: string, method = 'GET', body?: object, token?: string) => {
    const headers = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
    return fetch(new URL(path, url), {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  };
}
async function settings(request: Request): Promise<CapabilitySettings> {
  const response = await request(capabilities);
  expect(response.status).toBe(200);
  return response.json() as Promise<CapabilitySettings>;
}
async function check(request: Request, agent: string): Promise<AgentCheck> {
  const response = await request(connection, 'POST', { agent });
  expect(response.status).toBe(200);
  return response.json() as Promise<AgentCheck>;
}
function incoming(request: Request, agent: string, token: string) {
  return request(
    '/v1/agents/submit',
    'POST',
    {
      agent,
      prompt: 'Outside job',
      idempotency_key: `outside-${agent}`,
    },
    token,
  );
}

test('agent checks use the active route and do not submit or grant access', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-settings-')));
  const { options, usual, token } = fixture(root);
  const local = localPeers();
  const runtime = startTestRuntime(options, { ...voicePeer(), agents: local.agents });
  const request = requests(runtime.url);
  try {
    const before = await settings(request);
    expect(before.agentTargets).toMatchObject([
      {
        name: 'worker',
        source: 'Imported profile settings',
        folderSource: 'Imported profile settings',
        voice: 'allowed',
        handWork: false,
        workingFolder: usual,
        actions: ['questions', 'permissions', 'cancel', 'working-folder'],
        recovery: 'lost',
      },
      {
        name: 'relay',
        voice: 'allowed',
        handWork: true,
        actions: ['follow-up'],
        recovery: 'reattach',
      },
    ]);
    expect((await request(selection, 'PUT', { agent: 'relay' }, token)).status).toBe(403);
    expect(local.methods).toEqual([]);
    expect(await check(request, 'worker')).toMatchObject({ status: 'passed' });
    expect(await check(request, 'relay')).toMatchObject({ status: 'unsupported' });
    local.offline(true);
    const failure = await check(request, 'worker');
    expect(failure.status).toBe('failed');
    expect(failure.detail).toContain('try again');
    expect(local.methods).toEqual([{ name: 'initialize', folder: usual }]);
    expect(local.closes()).toBe(1);
    expect(local.external).toEqual([]);
    expect((await runtime.agents.tasks()).tasks).toEqual([]);
    expect(await settings(request)).toEqual(before);
    expect((await incoming(request, 'worker', token)).status).toBe(403);
    const admitted = await incoming(request, 'relay', token);
    expect(admitted.status).toBe(200);
    expect(await admitted.json()).toMatchObject({ agent: 'relay' });
    expect(local.external).toEqual(['fixture__submit']);
  } finally {
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a chosen default and an explicit override reach their intended targets once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-settings-')));
  const { options, usual, chosen } = fixture(root);
  const local = localPeers();
  const voice = voicePeer();
  const runtime = startTestRuntime(options, { ...voice, agents: local.agents });
  const request = requests(runtime.url);
  const cleanup: (() => void)[] = [];
  try {
    expect((await request(selection, 'PUT', { agent: 'worker' })).status).toBe(200);
    await client(runtime.url, cleanup);
    expect(await voice.submit(null)).toMatchObject({
      status: 'succeeded',
      result: { workingFolder: usual },
    });
    expect(voice.instructions()).toContain(
      'do not use agent_submit, another session or your own search as a substitute',
    );
    expect(await voice.submit(null, chosen)).toMatchObject({
      status: 'succeeded',
      result: { workingFolder: chosen },
    });
    expect(await voice.submit('relay')).toMatchObject({ status: 'succeeded' });
    expect((await request(selection, 'PUT', { agent: 'relay' })).status).toBe(200);
    const tasks = (await runtime.agents.tasks()).tasks;
    expect(tasks).toHaveLength(3);
    expect(tasks.find((task) => task.workingFolder === usual)).toMatchObject({ agent: 'worker' });
    expect(tasks.find((task) => task.workingFolder === chosen)).toMatchObject({ agent: 'worker' });
    expect(tasks.find((task) => task.agent === 'relay')).toBeDefined();
    expect(local.methods.filter(({ name }) => name === 'session/prompt')).toEqual([
      { name: 'session/prompt', folder: usual },
      { name: 'session/prompt', folder: chosen },
    ]);
    expect(local.external.filter((name) => name === 'fixture__submit')).toEqual([
      'fixture__submit',
    ]);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a default is cleared when its agent is removed and stays clear after adding it again', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-settings-')));
  const { options } = fixture(root);
  const local = localPeers();
  const runtime = startTestRuntime(options, {
    ...voicePeer(),
    agents: local.agents,
    hasProgram: (name) => name === 'codex' || name === 'npx',
  });
  const request = requests(runtime.url);
  const cleanup: (() => void)[] = [];
  const add = async (on: boolean) =>
    expect((await request(capabilities, 'PUT', { agents: { codex: on } })).status).toBe(200);
  try {
    await add(true);
    expect((await request(selection, 'PUT', { agent: 'codex' })).status).toBe(200);
    const call = await client(runtime.url, cleanup);
    await add(false);
    expect(await settings(request)).toMatchObject({ pending: true, preferredAgent: 'codex' });
    call.ws.send(JSON.stringify({ type: 'finish' }));
    await call.closed;

    const applied = await request(capabilities + '/apply', 'POST');
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ pending: false, preferredAgent: null });
    await add(true);
    expect((await settings(request)).preferredAgent).toBeNull();
    await client(runtime.url, cleanup);
    expect(JSON.stringify(await listed(runtime))).not.toContain('preferred');
    expect(local.external).toEqual([]);
    expect((await runtime.agents.tasks()).tasks).toEqual([]);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a rejected reasoning change leaves the confirmed model and the agent for new work in place', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-settings-reasoning-')));
  const { options, usual } = fixture(root);
  const local = localPeers();
  const voice = provider((frame, events) => {
    if (frame['type'] !== 'session.update') return;
    queueMicrotask(() =>
      events.message(
        JSON.stringify({
          type: 'error',
          error: {
            code: 'unsupported_setting',
            message: 'Fixture refused the reasoning model',
            client_event_id: frame['event_id'],
          },
        }),
      ),
    );
  });
  const runtime = startTestRuntime(options, { liveSockets: voice.factory, agents: local.agents });
  const request = requests(runtime.url);
  const cleanup: (() => void)[] = [];
  try {
    expect((await request(selection, 'PUT', { agent: 'worker' })).status).toBe(200);
    await client(runtime.url, cleanup);
    const settingsUrl = new URL('/v1/settings/live?catalog=false', runtime.url);
    const response = await fetch(settingsUrl, {
      method: 'PUT',
      headers: { Origin: settingsUrl.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adapters: { 'gpt-live': { configVersion: 1, values: { responsesModel: 'gpt-6.1-terra' } } },
      }),
    });
    expect(response.status).toBe(200);
    const result = (await response.json()) as LiveSettings;
    expect(result.call).toMatchObject({
      status: 'rejected',
      model: 'gpt-6.1-terra',
      previousModel: 'test-backend',
    });
    expect(result.callReasoning).toEqual({ model: 'test-backend', selectable: true });
    expect((await settings(request)).preferredAgent).toBe('worker');
    const output = voice.result('new-work');
    voice.call('new-work', 'agent_submit', {
      agent: null,
      prompt: 'Report the folder',
      idempotency_key: 'after-rejection',
    });
    await output;
    await local.prompted;
    expect((await runtime.agents.tasks()).tasks).toMatchObject([
      { agent: 'worker', workingFolder: usual },
    ]);
    expect(local.methods.filter(({ name }) => name === 'session/prompt')).toEqual([
      { name: 'session/prompt', folder: usual },
    ]);
    expect(voice.requests.filter(({ type }) => type === 'session.start')).toHaveLength(1);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a submission replay still names the original task after switching the default', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-settings-')));
  const { options, usual } = fixture(root);
  const local = localPeers();
  const voice = provider();
  const runtime = startTestRuntime(options, { liveSockets: voice.factory, agents: local.agents });
  const request = requests(runtime.url);
  const cleanup: (() => void)[] = [];
  const input = { agent: null, prompt: 'Report the folder', idempotency_key: 'original' };
  const call = async (id: string, name: string, args: JsonValue) => {
    const output = voice.result(id);
    voice.call(id, name, args);
    const value = JSON.parse((await output).item.output) as { external: ExternalEnvelope };
    return JSON.parse(value.external.text) as { status: string; result: JsonValue };
  };
  try {
    expect((await request(selection, 'PUT', { agent: 'worker' })).status).toBe(200);
    await client(runtime.url, cleanup);
    expect(await call('preview', 'agent_working_folder', { agent: null })).toMatchObject({
      result: { agent: 'worker', workingFolder: usual },
    });
    const accepted = await call('first', 'agent_submit', input);
    expect(accepted).toMatchObject({ status: 'succeeded', result: { workingFolder: usual } });
    expect((await request(selection, 'PUT', { agent: 'relay' })).status).toBe(200);
    expect(await call('retry', 'agent_submit', input)).toEqual(accepted);
    expect(
      (await call('continue', 'agent_submit', { ...input, resume_task_id: 'task_fixture' })).status,
    ).not.toBe('succeeded');
    expect((await runtime.agents.tasks()).tasks).toHaveLength(1);
    expect(local.methods.filter(({ name }) => name === 'session/prompt')).toEqual([
      { name: 'session/prompt', folder: usual },
    ]);
    expect(local.external).toEqual([]);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(['codex', 'claude', 'pi'] as const)(
  'adding %s allows voice handoffs and leaves incoming handoffs off until enabled separately',
  async (agent) => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-agent-add-'));
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile.live]
adapter="fake"
[profile.tools]
enabled=[]
`,
    );
    const local = localPeers();
    const runtime = startTestRuntime(
      { home, cwd: home, port: 0 },
      {
        agents: local.agents,
        hasProgram: (name) => name === agent || name === 'npx',
      },
    );
    try {
      const request = requests(runtime.url);
      const response = await request(capabilities, 'PUT', { agents: { [agent]: true } });
      expect(response.status).toBe(200);
      const added = await settings(request);
      expect(added.agents.find(({ name }) => name === agent)).toMatchObject({
        detected: true,
        configured: 'unlock',
      });
      expect(added.agentTargets).toMatchObject([
        { name: agent, voice: 'allowed', handWork: false },
      ]);
      expect(await check(request, agent)).toMatchObject({ status: 'passed' });
      expect((await settings(request)).tokens).toEqual([]);
      expect(local.methods.map(({ name }) => name)).toEqual(['initialize']);
      expect((await runtime.agents.tasks()).tasks).toEqual([]);
    } finally {
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
