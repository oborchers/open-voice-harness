import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { taskText } from '@ovh/core';
import type {
  CapabilityChange,
  CapabilitySettings,
  CodingAgentTokenResult,
} from '@ovh/core/contracts';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture(programs: string[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-session-agent-')));
  cleanup.push(() => rmSync(home, { force: true, recursive: true }));
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="none"
[profile.live]
adapter="fake"
[profile.tools]
enabled=[]
`,
  );
  const options = { home, cwd: home, port: 0 };
  const app = start(options, { hasProgram: (name) => programs.includes(name) });
  cleanup.push(() => app.close());
  const call = (route: string, method = 'GET', body?: unknown, token?: string) =>
    fetch(new URL(route, app.url), {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const settings = async () =>
    (await (await call('v1/settings/capabilities')).json()) as CapabilitySettings;
  const change = async (body: CapabilityChange) => {
    const response = await call('v1/settings/capabilities', 'PUT', body);
    const result = (await response.json()) as CapabilitySettings & { error?: string };
    return { status: response.status, ...result };
  };
  const desk = async () => (await settings()).agents.find((agent) => agent.name === 'desk');
  const unlock = () => readFileSync(join(home, 'profiles/default/unlock.toml'), 'utf8');
  return { app, call, settings, change, desk, unlock };
}

test('a running session is added without any program, and takes work with its token', async () => {
  const f = fixture();
  expect(await f.desk()).toMatchObject({ detected: true, runner: true, sender: 'desk' });
  expect((await f.desk())?.configured).toBeUndefined();

  const added = await f.change({ agents: { desk: true } });
  expect(added).toMatchObject({ status: 200, pending: false, otherAgents: [] });
  expect(f.app.config.values.profile.agents?.['desk']).toMatchObject({
    backend: 'pull',
    sender: 'desk',
  });
  expect(f.app.tools.definitions().map(({ name }) => name)).toContain('agent_submit');

  const created = (await (
    await f.call('v1/settings/coding-agents', 'POST', { action: 'create', sender: 'desk' })
  ).json()) as CodingAgentTokenResult;
  const id = f.app.agents.submit('desk', taskText('Is the build green?'), 'build').taskId;
  const taken = await f.call('v1/agents/take', 'POST', { holder: 'one' }, created.token);
  expect(await taken.json()).toMatchObject({ task: { task_id: id, agent: 'desk' } });
});

test('a running session with an open task stays, and other settings still apply', async () => {
  const f = fixture(['codex', 'npx']);
  await f.change({ agents: { codex: true, desk: true }, handWork: { desk: true } });
  const id = f.app.agents.submit('desk', taskText('Is the build green?'), 'build').taskId;
  const before = f.unlock();

  const reason = (await f.desk())?.removalBlocked;
  expect(reason).toContain('Is the build green?');
  expect(reason).toContain('cancel');
  const refused = await f.change({ agents: { desk: false } });
  expect(refused).toMatchObject({ status: 409, error: reason });
  expect(f.unlock()).toBe(before);

  const other = await f.change({ tools: { read: true } });
  expect(other).toMatchObject({ status: 200, pending: false });

  await f.app.agents.cancel(id);
  expect((await f.desk())?.removalBlocked).toBeUndefined();
  const removed = await f.change({ agents: { desk: false } });
  expect(removed).toMatchObject({ status: 200, pending: false });
  expect(f.app.config.values.profile.agents?.['desk']).toBeUndefined();
  expect(f.app.config.values.profile.agents?.['codex']?.backend).toBe('acp');
});
