import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createToken, listTokens, revokeToken, rotateToken, start, trust } from '@ovh/server';
import { client } from './live-tool-helper';
import type {
  BrowserEffectiveConfig,
  CapabilityChange,
  CapabilitySettings,
  ClientAccessSettings,
  CodingAgentTokenResult,
} from '@ovh/core/contracts';

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.reverse().forEach((close) => close());
  cleanup.length = 0;
});

const starter = `config_version = 1
# A comment the settings must never remove.
[profile.live]
adapter = "fake"
[profile.tools]
enabled = []
search_backend = "disabled"
`;

function fixture(profile = starter, programs = ['claude', 'codex', 'npx']) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-capabilities-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'profiles/default/profile.toml');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, profile);
  const options = { home, cwd: home, port: 0 };
  const runtime = start(options, { hasProgram: (name) => programs.includes(name) });
  cleanup.push(() => runtime.close());
  const call = (route: string, method = 'GET', body?: unknown, headers?: Record<string, string>) =>
    fetch(new URL(route, runtime.url), {
      method,
      ...(body === undefined
        ? { headers: headers ?? {} }
        : {
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify(body),
          }),
    });
  const settings = async () =>
    (await (await call('/v1/settings/capabilities')).json()) as CapabilitySettings;
  const change = async (body: CapabilityChange) => {
    const response = await call('/v1/settings/capabilities', 'PUT', body);
    expect(await response.clone().text()).not.toContain('"error"');
    return (await response.json()) as CapabilitySettings;
  };
  const toolNames = () => runtime.tools.definitions().map(({ name }) => name);
  const unlock = join(home, 'profiles/default/unlock.toml');
  return { home, path, unlock, runtime, call, settings, change, toolNames };
}

test('tool switches live in unlock.toml and apply without a restart', async () => {
  const f = fixture();
  expect(f.toolNames()).toEqual([]);
  const next = await f.change({ tools: { read: true, bash: true } });
  expect(next.pending).toBe(false);
  expect(
    next.tools
      .filter(({ enabled }) => enabled)
      .map(({ name }) => name)
      .sort(),
  ).toEqual(['bash', 'read']);
  expect(f.toolNames().sort()).toEqual(['answer', 'bash', 'read']);
  expect(readFileSync(f.path, 'utf8')).toBe(starter);
  expect(readFileSync(f.unlock, 'utf8')).toStartWith('# Written by Open Voice Harness');
  await f.change({ tools: { bash: false } });
  expect(f.toolNames().sort()).toEqual(['answer', 'read']);
});

test('switching off one tool of an unrestricted profile writes an explicit list', async () => {
  const f = fixture('config_version = 1\n[profile.live]\nadapter = "fake"\n');
  const settings = await f.settings();
  expect(settings.allTools).toBe(true);
  const effective = (await (
    await f.call('/v1/settings/effective')
  ).json()) as BrowserEffectiveConfig;
  for (const name of ['skills_list', 'skill_load'] as const) {
    expect(settings.skillTools).toContainEqual({ name, enabled: true });
    expect(effective.capabilities?.tools).toContainEqual({
      label: name,
      value: true,
      source: 'defaults',
    });
  }
  expect(f.toolNames()).toContain('bash');
  const next = await f.change({ tools: { bash: false } });
  expect(next.allTools).toBe(false);
  expect(f.toolNames()).not.toContain('bash');
  expect(f.toolNames()).toContain('read');
  expect(f.toolNames()).toContain('skills_list');
  expect(f.toolNames()).toContain('skill_load');
  expect(f.toolNames()).toContain('agent_list');
});

for (const name of ['claude', 'pi'] as const) {
  test(`adding ${name} offers it to the voice and removing it takes everything back`, async () => {
    const f = fixture(starter, [name, 'npx']);
    const entry = async () => (await f.settings()).agents.find((agent) => agent.name === name);
    expect(await entry()).toMatchObject({ detected: true, runner: true });
    const added = await f.change({ agents: { [name]: true }, handWork: { [name]: true } });
    expect(await entry()).toMatchObject({ configured: 'unlock', handWork: true });
    expect(added.otherAgents).not.toContain(name);
    expect(f.toolNames()).toContain('agent_submit');
    expect(f.runtime.config.values.profile.agents?.[name]?.backend).toBe('acp');
    await f.change({ agents: { [name]: false } });
    expect((await entry())?.configured).toBeUndefined();
    // Call control has nothing to do with agents, so it stays.
    expect(f.toolNames().sort()).toEqual([
      'answer',
      'call_control',
      'conversation_updates',
      'status',
    ]);
    expect(f.runtime.config.values.profile.agent_jobs?.agents).toEqual([]);
  });
}

for (const name of ['opencode', 'goose'] as const) {
  test(`adding ${name} needs no npx`, async () => {
    const f = fixture(starter, [name]);
    await f.change({ agents: { [name]: true } });
    const added = (await f.settings()).agents.find((agent) => agent.name === name);
    expect(added).toMatchObject({ detected: true, runner: true, configured: 'unlock' });
    expect(f.runtime.config.values.profile.agents?.[name]).toMatchObject({
      command: name,
      args: ['acp'],
    });
  });
}

test('unusable requests are refused with a reason and change nothing', async () => {
  const f = fixture(starter, ['claude']);
  for (const body of [
    { agents: { claude: true } },
    { agents: { codex: true } },
    { agents: { pi: true } },
    { agents: { goose: true } },
    { handWork: { codex: true } },
    { search: { mode: 'builtin', provider: 'searxng' } },
  ] satisfies CapabilityChange[]) {
    const response = await f.call('/v1/settings/capabilities', 'PUT', body);
    expect(response.status).toBe(409);
  }
  expect(existsSync(f.unlock)).toBe(false);
  expect((await f.call('/v1/settings/capabilities', 'PUT', { tools: { nope: true } })).status).toBe(
    400,
  );
});

test('local search is configured and offered, then switched off', async () => {
  const f = fixture();
  const on = await f.change({ search: { mode: 'builtin', provider: 'brave' } });
  expect(on.search).toMatchObject({
    mode: 'builtin',
    provider: 'brave',
    api_key: 'secret:brave',
  });
  expect(f.toolNames()).toContain('web_search');
  const off = await f.change({ search: { mode: 'off' } });
  expect(off.search.mode).toBe('off');
  expect(f.toolNames()).not.toContain('web_search');
});

test('connecting an agent shows the token once and keeps its questions answerable', async () => {
  const f = fixture();
  const create = await f.call('/v1/settings/coding-agents', 'POST', {
    action: 'create',
    sender: 'claude-code',
  });
  const result = (await create.json()) as CodingAgentTokenResult;
  expect(result.token?.length).toBeGreaterThanOrEqual(32);
  expect(result.settings.tokens).toMatchObject([{ sender: 'claude-code', submit: false }]);
  expect(result.settings.mcpUrl).toBe(new URL('/mcp', f.runtime.url).href);
  expect(f.toolNames().sort()).toEqual([
    'answer',
    'conversation_updates',
    'message_defer',
    'message_resume',
    'status',
  ]);
  expect(JSON.stringify(await f.settings())).not.toContain(result.token);
  const bearer = { Authorization: `Bearer ${result.token}` };
  expect((await f.call('/v1/settings/capabilities', 'GET', undefined, bearer)).status).toBe(403);
  const id = result.settings.tokens[0]!.id;
  const access = await f.call('/v1/settings/client-access');
  expect(access.headers.get('cache-control')).toBe('no-store');
  const summary = await access.text();
  expect(summary).not.toContain(result.token);
  expect(JSON.parse(summary) as ClientAccessSettings).toEqual({
    authMode: 'none',
    editable: true,
    issued: [{ id, sender: 'claude-code', submit: false }],
  });
  expect((await f.call('/v1/settings/client-access', 'GET', undefined, bearer)).status).toBe(403);
  const revoked = await f.call('/v1/settings/coding-agents', 'POST', { action: 'revoke', id });
  expect(((await revoked.json()) as CodingAgentTokenResult).settings.tokens).toEqual([]);
});

test('a configured bearer appears by its owner ID and keeps its existing lifecycle', async () => {
  const name = 'OVH_CLIENT_ACCESS_TEST_TOKEN';
  const secret = 'fixture-configured-access-' + '0'.repeat(32);
  process.env[name] = secret;
  try {
    const f = fixture(starter + `\n[auth]\ntoken_env="${name}"\n`);
    const read = async () => {
      const response = await f.call('/v1/settings/client-access');
      const text = await response.text();
      expect(text).not.toContain(secret);
      return JSON.parse(text) as ClientAccessSettings;
    };
    const { configuredId } = await read();
    expect(configuredId).toStartWith('tok_');
    const rotate = await f.call('/v1/settings/coding-agents', 'POST', {
      action: 'rotate',
      id: 'configured',
    });
    expect(rotate.status).toBe(409);
    const revoke = await f.call('/v1/settings/coding-agents', 'POST', {
      action: 'revoke',
      id: 'configured',
    });
    expect(revoke.status).toBe(200);
    expect((await read()).configuredId).toBeUndefined();
    const denied = await f.call('/v1/voice/status', 'GET', undefined, {
      Authorization: `Bearer ${secret}`,
    });
    expect(denied.status).toBe(401);
  } finally {
    delete process.env[name];
  }
});

test('proxied and foreign requests may neither read nor change capabilities', async () => {
  const f = fixture();
  for (const headers of [
    { Origin: 'https://evil.example' },
    { 'X-Forwarded-For': '203.0.113.1' },
  ] as Record<string, string>[]) {
    expect((await f.call('/v1/settings/capabilities', 'GET', undefined, headers)).status).toBe(403);
    const write = await f.call(
      '/v1/settings/capabilities',
      'PUT',
      { tools: { bash: true } },
      headers,
    );
    expect(write.status).toBe(403);
  }
  expect(existsSync(f.unlock)).toBe(false);
});

test('a running call is never cut off, and Apply takes effect once it has ended', async () => {
  const f = fixture();
  const session = (await (await f.call('/v1/session')).json()) as { session: { id: string } };
  const voice = await client(f.runtime.url, cleanup);
  const saved = await f.change({ tools: { read: true } });
  expect(saved).toMatchObject({ pending: true, busy: 'A voice call is running.' });
  expect(f.toolNames()).toEqual([]);
  const early = await f.call('/v1/settings/capabilities/apply', 'POST', {});
  expect(early.status).toBe(409);
  voice.ws.send(JSON.stringify({ type: 'finish' }));
  await voice.closed;
  const applied = await f.call('/v1/settings/capabilities/apply', 'POST', {});
  expect(((await applied.json()) as CapabilitySettings).pending).toBe(false);
  expect(f.toolNames()).toEqual(['read']);
  expect(await (await f.call('/v1/session')).json()).toMatchObject({
    session: { id: session.session.id },
  });
});

test('hand edits show as not applied, and unsupported search says why', async () => {
  const f = fixture();
  expect((await f.settings()).search).toMatchObject({ mode: 'off' });
  expect((await f.settings()).search.hostedUnavailable).toContain('your own search service');
  writeFileSync(f.path, starter.replace('enabled = []', 'enabled = ["glob"]'));
  expect((await f.settings()).pending).toBe(true);
  await f.call('/v1/settings/capabilities/apply', 'POST', {});
  expect(f.toolNames()).toEqual(['glob']);
  const local = await f.change({
    search: { mode: 'builtin', provider: 'searxng', base_url: 'http://localhost:8888/' },
  });
  expect(local.search).toMatchObject({ mode: 'builtin', base_url: 'http://localhost:8888/' });
  const unknown = await f.call('/v1/settings/capabilities', 'PUT', {
    search: { mode: 'builtin', provider: 'other' },
  });
  expect(unknown.status).toBe(409);
});

test('values from a trusted project profile are reported as locked', async () => {
  const f = fixture();
  const project = join(f.home, '.ovh/profiles/default/profile.toml');
  mkdirSync(dirname(project), { recursive: true });
  writeFileSync(project, 'config_version = 1\n[profile.tools]\nenabled = ["grep"]\n');
  expect((await f.settings()).locked).toEqual([]);
  trust({ home: f.home, cwd: f.home });
  expect((await f.settings()).locked).toEqual(['tools']);
});

test('tokens can be renewed and revoked, and work only with submit permission', async () => {
  const f = fixture();
  const act = async (body: object) => {
    const response = await f.call('/v1/settings/coding-agents', 'POST', body);
    return { response, result: (await response.json()) as CodingAgentTokenResult };
  };
  expect(
    (await act({ action: 'create', sender: 'codex', submit: true, transcriptVerify: true }))
      .response.status,
  ).toBe(400);
  expect(
    (await act({ action: 'set-transcript-verify', id: 'tok_x', transcriptVerify: true })).response
      .status,
  ).toBe(400);
  const created = await act({ action: 'create', sender: 'codex', submit: true });
  expect(created.response.status).toBe(200);
  const [issued] = created.result.settings.tokens;
  expect(created.result.settings.tokens).toHaveLength(1);
  expect(issued).toEqual({ id: issued!.id, sender: 'codex', submit: true });
  const id = issued!.id;
  const renewed = await act({ action: 'rotate', id });
  expect(renewed.result.token).not.toBe(created.result.token);
  expect(renewed.result.settings.tokens).toMatchObject([{ id, submit: true }]);
  expect((await act({ action: 'rotate', id: 'tok_missing' })).response.status).toBe(409);
});

test('the command line manages the same tokens', () => {
  const f = fixture();
  const options = { home: f.home, cwd: f.home };
  createToken(options, 'cli');
  const [entry] = listTokens(options);
  expect(rotateToken(options, entry!.id).length).toBeGreaterThanOrEqual(32);
  revokeToken(options, entry!.id);
  expect(listTokens(options)).toEqual([]);
});

test('choices that would not start or would be shadowed are refused', async () => {
  const strict = fixture(starter + '[profile]\nminimum_effect_guarantee = "gated"\n');
  const agent = await strict.call('/v1/settings/capabilities', 'PUT', { agents: { claude: true } });
  expect(agent.status).toBe(409);
  expect(existsSync(strict.unlock)).toBe(false);
  const f = fixture();
  const project = join(f.home, '.ovh/profiles/default/profile.toml');
  mkdirSync(dirname(project), { recursive: true });
  writeFileSync(project, 'config_version = 1\n[profile.tools]\nenabled = ["grep"]\n');
  trust({ home: f.home, cwd: f.home });
  const shadowed = await f.call('/v1/settings/capabilities', 'PUT', { tools: { read: true } });
  expect(await shadowed.text()).toContain('overrides');
  expect(existsSync(f.unlock)).toBe(false);
});

test('a profile kept in config.toml takes the choices too', async () => {
  const f = fixture();
  rmSync(f.path);
  writeFileSync(join(f.home, 'config.toml'), starter);
  await f.change({ tools: { read: true } });
  expect((await f.settings()).tools.find(({ name }) => name === 'read')?.enabled).toBe(true);
});

test('removing the provider by hand keeps the running settings', async () => {
  const f = fixture();
  writeFileSync(f.path, 'config_version = 1\n[profile.tools]\nenabled = ["glob"]\n');
  const response = await f.call('/v1/settings/capabilities/apply', 'POST', {});
  expect(await response.text()).toContain('No voice provider');
  expect(f.toolNames()).toEqual([]);
});

test('an unrestricted client delegation profile gains no grant when a tool is switched off', async () => {
  const f = fixture(
    'config_version = 1\n[profile.live]\nadapter = "fake"\n[profile.live.adapters.fake]\ndelegation = "client"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "fixture-model"\napi_key = "env:FIXTURE_KEY"\n',
  );
  const before = await f.settings();
  expect(before.tools.find(({ name }) => name === 'bash')?.enabled).toBe(false);
  const after = await f.change({ tools: { read: false } });
  expect(
    after.tools
      .filter(({ enabled }) => enabled)
      .map(({ name }) => name)
      .sort(),
  ).toEqual(['glob', 'grep']);
  expect(after.skillTools).toEqual([
    { name: 'skills_list', enabled: true },
    { name: 'skill_load', enabled: true },
  ]);
});

test('a reload still serves requests after the startup conversation was deleted', async () => {
  const f = fixture();
  const listed = await f.call('/v1/conversations');
  const { selectedId } = (await listed.json()) as { selectedId: string };
  const idempotent = { 'Idempotency-Key': 'fixture' };
  const made = await f.call('/v1/conversations', 'POST', {}, idempotent);
  expect(made.status).toBe(200);
  const removed = await f.call(`/v1/conversations/${selectedId}`, 'DELETE', undefined, {
    'Idempotency-Key': 'fixture-delete',
  });
  expect(await removed.text()).not.toContain('"error"');
  await f.change({ tools: { read: true } });
  expect((await f.call('/v1/session')).status).toBe(200);
});

test('a tool file broken after the start leaves the running runtime open', async () => {
  const f = fixture();
  await f.change({ tools: { read: true } });
  mkdirSync(join(f.home, 'tools'), { recursive: true });
  writeFileSync(join(f.home, 'tools/broken.json'), '{');
  const response = await f.call('/v1/settings/capabilities', 'PUT', { tools: { glob: true } });
  expect(await response.text()).toContain('previous settings are still running');
  expect(f.toolNames()).toEqual(['read']);
  const voice = await client(f.runtime.url, cleanup);
  voice.ws.send(JSON.stringify({ type: 'finish' }));
  await voice.closed;
});
