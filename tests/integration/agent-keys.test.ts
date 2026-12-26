import { afterEach, expect, test } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { taskText } from '@ovh/core';
import type { SecretSlotList } from '@ovh/core/contracts';
import { createToken, report } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { waitAgentTask } from './agent-wait';

/** Made up for this test. The quote and backslash make a JSON line spell it differently. */
const key = 'synthetic-agent-key-"7"\\x';
const second = 'synthetic-second-key';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function profile(log: string, name: string, extra: string, mode = '') {
  const args = [resolve('tests/fixtures/pi-acp-key-peer.mjs'), log, name, mode];
  return `[profile.agents.${name}]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify(args)}
${extra}
`;
}

function fixture(worker = '', other = '') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-keys-')));
  const home = join(cwd, 'home');
  const log = join(cwd, 'starts.ndjson');
  mkdirSync(home);
  writeFileSync(log, '');
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="none"
[profile]
secret_store="file"
${profile(log, 'worker', worker)}
${profile(log, 'other', other)}
${profile(log, 'holding', '', 'hold')}
`,
  );
  const options = { cwd, home, port: 0 };
  const app = start(options, { hasProgram: () => true });
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  cleanup.push(() => app.close());
  /** What every started process was given. */
  const starts = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, string | null>);
  const stored = () => {
    try {
      return readdirSync(join(home, 'secrets'));
    } catch {
      return [];
    }
  };
  const call = (path: string, method = 'GET', body?: BodyInit, headers: HeadersInit = {}) =>
    fetch(new URL(path, app.url), {
      method,
      headers: { Origin: new URL(app.url).origin, ...Object.fromEntries(new Headers(headers)) },
      ...(body === undefined ? {} : { body }),
    });
  const list = async () => (await (await call('/v1/settings/secrets')).json()) as SecretSlotList;
  const save = (reference: string, value: string) =>
    call('/settings/secrets', 'POST', new URLSearchParams({ reference, value }));
  const remove = (reference: string) =>
    call('/v1/settings/secrets', 'DELETE', JSON.stringify({ reference }), {
      'Content-Type': 'application/json',
    });
  const run = async (agent: string, id: string) => {
    const { taskId } = app.agents.submit(agent, taskText(id), id);
    await waitAgentTask(app.store, taskId, 'completed', 'failed');
    return app.agents.result(taskId);
  };
  return { app, home, options, starts, stored, call, list, save, remove, run };
}

const row = (list: SecretSlotList, agent: string, variable = 'OPENROUTER_API_KEY') =>
  list.providers?.find((entry) => entry.agent === agent && entry.slot === variable);

/** Every byte under the home apart from the key store itself. */
function written(folder: string): string {
  return readdirSync(folder, { withFileTypes: true })
    .filter(({ name }) => name !== 'secrets')
    .map((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return written(path);
      return entry.isFile() ? readFileSync(path, 'latin1') : '';
    })
    .join('');
}

test('a key reaches only the process of its agent and no record of OVH', async () => {
  const f = fixture();
  expect(row(await f.list(), 'worker')).toMatchObject({
    status: 'missing',
    optional: true,
    writable: true,
    removable: false,
  });
  const reply = await f.save('agent.worker.OPENROUTER_API_KEY', key);
  expect(reply.status).toBe(200);
  expect(await reply.text()).not.toContain('synthetic-agent-key');
  expect(row(await f.list(), 'worker')).toMatchObject({
    status: 'unverified',
    optional: false,
    removable: true,
  });

  const result = await f.run('worker', 'with a key');
  expect(result.output).toBe('key is [redacted]');
  expect((await f.run('other', 'without one')).output).toBe('key is nothing');
  expect(f.starts().map((start) => [start['agent'], start['OPENROUTER_API_KEY']])).toEqual([
    ['worker', key],
    ['other', null],
  ]);

  const answers = [
    JSON.stringify(result),
    JSON.stringify(await f.list()),
    JSON.stringify(f.app.store.events(0)),
    JSON.stringify(report(f.options, f.app.store.events(0)[0]!.sessionId)),
  ];
  // Closing writes the last diagnostics, then the database is complete on disk.
  f.app.close();
  for (const text of [...answers, written(f.home)]) {
    expect(text).not.toContain('synthetic-agent-key');
    expect(text).not.toContain(key.slice(10));
  }
  expect(written(f.home)).toContain('stderr [redacted]');
  expect(written(f.home)).toContain('printenv [redacted]');
});

test('a declared key that is not there starts nothing and names it', async () => {
  const f = fixture(`[profile.agents.worker.env_secrets]
OPENROUTER_API_KEY="secret:agents/worker/declared"
SECOND_KEY="env:OVH_TEST_UNSET_VARIABLE"`);
  const result = await f.run('worker', 'missing');
  expect(result).toMatchObject({
    state: 'failed',
    rejectionCode: 'agent_key_missing',
    rejectionMessage:
      'OPENROUTER_API_KEY is not set for worker. Enter it in Settings under Agents, worker.',
  });
  expect(f.starts()).toEqual([]);

  // The declared name is where the settings save it. The server variable stays missing.
  expect((await f.save('agent.worker.OPENROUTER_API_KEY', key)).status).toBe(200);
  expect((await f.run('worker', 'half')).rejectionMessage).toBe(
    'SECOND_KEY for worker comes from the server variable OVH_TEST_UNSET_VARIABLE, which is not set.',
  );
  expect((await f.save('agent.worker.SECOND_KEY', second)).status).toBe(400);
  expect(f.starts()).toEqual([]);
});

test('a removed key is deleted and no longer given to the agent', async () => {
  const f = fixture();
  await f.save('agent.worker.OPENROUTER_API_KEY', key);
  await f.save('agent.worker.SECOND_KEY', second);
  expect(f.stored()).toHaveLength(2);
  await f.run('worker', 'both');
  expect(f.starts().at(-1)).toMatchObject({ OPENROUTER_API_KEY: key, SECOND_KEY: second });

  expect((await f.remove('agent.worker.OPENROUTER_API_KEY')).status).toBe(200);
  expect(f.stored()).toHaveLength(1);
  expect(row(await f.list(), 'worker')).toMatchObject({ status: 'missing', optional: true });
  await f.run('worker', 'one');
  expect(f.starts().at(-1)).toMatchObject({ OPENROUTER_API_KEY: null, SECOND_KEY: second });
});

test('a key that two agents share can be replaced but not deleted through one', async () => {
  const shared = (name: string) =>
    `[profile.agents.${name}.env_secrets]\nOPENROUTER_API_KEY="secret:agents/shared"`;
  const f = fixture(shared('worker'), shared('other'));
  // Without naming what it affects, the write is refused.
  expect((await f.save('agent.worker.OPENROUTER_API_KEY', key)).status).toBe(409);
  const { writeTarget } = row(await f.list(), 'worker')!;
  const reply = await f.call(
    '/settings/secrets',
    'POST',
    new URLSearchParams({
      reference: 'agent.worker.OPENROUTER_API_KEY',
      value: key,
      target: writeTarget,
    }),
  );
  expect(reply.status).toBe(200);
  expect(row(await f.list(), 'worker')).toMatchObject({
    status: 'unverified',
    shared: ['agent.other.OPENROUTER_API_KEY'],
    removable: false,
  });
  expect((await f.remove('agent.worker.OPENROUTER_API_KEY')).status).toBe(400);
  expect(f.stored()).toHaveLength(1);
});

test('removing an agent deletes the keys that the settings stored for it', async () => {
  const f = fixture();
  const change = async (on: boolean) =>
    (
      await f.call('/v1/settings/capabilities', 'PUT', JSON.stringify({ agents: { pi: on } }), {
        'Content-Type': 'application/json',
      })
    ).status;
  expect(await change(true)).toBe(200);
  await f.save('agent.pi.OPENROUTER_API_KEY', key);
  await f.save('agent.worker.OPENROUTER_API_KEY', second);
  expect(f.stored()).toHaveLength(2);
  // Queued work of the agent would still start, and without its key.
  const held = f.app.agents.submit('holding', taskText('hold'), 'hold').taskId;
  await waitAgentTask(f.app.store, held, 'running', 'accepted', 'failed');
  expect(await change(false)).toBe(409);
  expect(f.stored()).toHaveLength(2);
  await f.app.agents.cancel(held);
  await waitAgentTask(f.app.store, held, 'cancelled', 'completed', 'failed', 'unknown');
  expect(await change(false)).toBe(200);
  expect(f.stored()).toHaveLength(1);
  expect(readFileSync(join(f.home, 'state/preferences/agent-keys.toml'), 'utf8')).not.toContain(
    'agents.pi',
  );
});

test('connected agents and unconfirmed requests reach no key', async () => {
  const f = fixture();
  await f.save('agent.worker.OPENROUTER_API_KEY', key);
  const token = createToken(f.options, 'connected', true);
  const reference = 'agent.worker.OPENROUTER_API_KEY';
  const requests: [string, string, string | undefined, string][] = [
    ['GET', '/v1/settings/secrets', undefined, 'application/json'],
    ['DELETE', '/v1/settings/secrets', JSON.stringify({ reference }), 'application/json'],
    [
      'POST',
      '/settings/secrets',
      `reference=${reference}&value=other`,
      'application/x-www-form-urlencoded',
    ],
  ];
  for (const [method, path, body, type] of requests) {
    const reply = await f.call(path, method, body, {
      Authorization: `Bearer ${token}`,
      'Content-Type': type,
    });
    expect([401, 403]).toContain(reply.status);
  }
  const unconfirmed = await fetch(new URL('/v1/settings/secrets', f.app.url), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference }),
  });
  expect(unconfirmed.status).toBe(403);
  expect(row(await f.list(), 'worker')?.status).toBe('unverified');
  // No tool of the voice model reaches the keys.
  expect(JSON.stringify(f.app.tools.definitions())).not.toMatch(/env_secrets|settings\/secrets/);
});

test('names that OVH sets itself cannot carry a key', async () => {
  const f = fixture();
  expect((await f.save('agent.worker.OVH_HOME', key)).status).toBe(400);
  expect((await f.save('agent.worker.CODEX_CONFIG', key)).status).toBe(400);
  expect((await f.save('agent.nobody.OPENROUTER_API_KEY', key)).status).toBe(400);
  expect(f.stored()).toEqual([]);
});
