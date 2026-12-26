import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { taskText } from '@ovh/core';
import type { AgentModelList, AgentOptions, TaskId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import lists from '../fixtures/acp-model-options.json';
import { waitAgentTask } from './agent-wait';

interface Call {
  method: string;
  params: { configId?: string; value?: string; sessionId?: string; pid?: number };
}

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture(agent = 'pi', quirk = '', session = '') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-agent-model-')));
  const home = join(cwd, 'home');
  const log = join(cwd, 'messages.ndjson');
  mkdirSync(home);
  writeFileSync(log, '');
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="none"
[profile.agent_jobs]
agents=["worker"]
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-model-peer.mjs'), log, agent, quirk])}
${session}
[profile.agents.fixed]
backend="builtin"
[profile.agents.fixed.model]
adapter="openai-compatible"
model="fixed-model"
base_url="http://127.0.0.1:9"
`,
  );
  const options = { cwd, home, port: 0 };
  const open = () => {
    const app = start(options);
    cleanup.push(() => app.close());
    return app;
  };
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  const calls = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call);
  const methods = () => calls().map(({ method }) => method);
  const sets = () =>
    calls()
      .filter(({ method }) => method === 'session/set_config_option')
      .map(({ params }) => [params.configId, params.value]);
  /** Every agent process that started, and whether it still runs. */
  const alive = () =>
    calls()
      .filter(({ method }) => method === 'process')
      .filter(({ params }) => {
        try {
          return process.kill(params.pid!, 0);
        } catch {
          return false;
        }
      }).length;
  return { app: open(), open, options, calls, methods, sets, alive };
}

type App = ReturnType<typeof start>;
function api(app: App, path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  return fetch(new URL(path, app.url), {
    method,
    headers: { Origin: new URL(app.url).origin, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
}
const readOptions = async (app: App, model?: string) =>
  (await (
    await api(app, '/v1/settings/agent-options', 'POST', {
      agent: 'worker',
      ...(model ? { model } : {}),
    })
  ).json()) as AgentOptions;
const save = async (app: App, preference: object) => {
  const reply = await api(app, '/v1/settings/agent-models', 'PUT', {
    agent: 'worker',
    preference,
  });
  expect(reply.status).toBe(200);
  return (await reply.json()) as AgentModelList;
};
async function run(app: App, key: string, choice?: object, resumeTaskId?: TaskId) {
  const { taskId } = app.agents.submit('worker', taskText(key), key, [], {
    ...(choice ? { choice } : {}),
    ...(resumeTaskId ? { resumeTaskId } : {}),
  });
  await waitAgentTask(app.store, taskId, 'completed', 'failed');
  return app.agents.result(taskId);
}
async function until(done: () => boolean) {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(20);
  expect(done()).toBe(true);
}

const sol = 'openrouter/openai/gpt-6.2-sol';
const current = lists.pi.models[0]!.value;

test('reading options sends no prompt, deletes the session and ends the process', async () => {
  const f = fixture();
  const read = await readOptions(f.app);
  expect(read.status).toBe('listed');
  expect(read.models).toEqual(lists.pi.models);
  expect(read.efforts.map(({ value }) => value)).toEqual(['off', 'low', 'medium', 'high']);
  expect(f.methods()).toContain('session/delete');
  expect(f.methods()).not.toContain('session/prompt');
  await until(() => f.alive() === 0);
});

test('a failed read for goose without a provider says what to set', async () => {
  const f = fixture('goose', 'unset');
  const read = await readOptions(f.app);
  expect(read).toMatchObject({ status: 'failed', models: [], efforts: [] });
  expect(read.detail).toContain('GOOSE_PROVIDER and GOOSE_MODEL');
  await until(() => f.alive() === 0);
});

test('the levels are read for the chosen model, and a short first list is read again', async () => {
  const f = fixture('goose');
  const full = lists.goose.models;
  const later = full.at(-1)!.value;
  const read = await readOptions(f.app, later);
  expect(read.models).toEqual(full);
  expect(f.sets()).toContainEqual(['model', later]);
  expect(f.methods().at(-1)).toBe('session/delete');
  await until(() => f.alive() === 0);
});

test('a failed read still deletes the session and ends the process', async () => {
  const f = fixture('pi', 'refuses');
  expect(await readOptions(f.app, sol)).toEqual({ status: 'failed', models: [], efforts: [] });
  expect(f.methods().at(-1)).toBe('session/delete');
  await until(() => f.alive() === 0);
});

test('a read that the page abandons still deletes its session', async () => {
  const f = fixture('pi', 'slow');
  const page = new AbortController();
  const read = api(f.app, '/v1/settings/agent-options', 'POST', { agent: 'worker' }, page.signal);
  await until(() => f.methods().includes('session/new'));
  page.abort();
  expect(
    await read.then(
      () => 'answered',
      () => 'abandoned',
    ),
  ).toBe('abandoned');
  await until(() => f.methods().includes('session/delete'));
  await until(() => f.alive() === 0);
  expect(f.methods()).not.toContain('session/prompt');
});

test('leaving ends a stalled read at once and lets the next one start', async () => {
  const f = fixture('pi', 'stalls');
  const page = new AbortController();
  const read = api(
    f.app,
    '/v1/settings/agent-options',
    'POST',
    { agent: 'worker', model: sol },
    page.signal,
  );
  await until(() => f.sets().length === 1);
  const next = readOptions(f.app);
  page.abort();
  await read.catch(() => {});
  expect((await next).status).toBe('listed');
  expect(f.sets()).toHaveLength(1);
  expect(f.methods().filter((method) => method === 'session/delete')).toHaveLength(2);
  await until(() => f.alive() === 0);
});

test('the levels are read for the model of the profile when none is saved', async () => {
  const f = fixture(
    'pi',
    '',
    `[profile.agents.worker.acpSession]
model="${sol}"`,
  );
  expect((await readOptions(f.app)).status).toBe('listed');
  expect(f.sets()).toEqual([['model', sol]]);
});

test('a saved choice reaches the next task, and a task that names one wins', async () => {
  const f = fixture();
  expect((await run(f.app, 'nothing saved')).ran).toMatchObject({ model: current });
  expect(f.sets()).toEqual([]);
  const saved = await save(f.app, { model: sol, modelName: 'GPT-6.2 Sol', effort: 'high' });
  expect(saved.agents).toEqual([
    {
      name: 'worker',
      kind: 'choice',
      preference: { model: sol, modelName: 'GPT-6.2 Sol', effort: 'high' },
    },
    { name: 'fixed', kind: 'fixed', fixedModel: 'fixed-model', preference: {} },
  ]);
  const first = await run(f.app, 'saved');
  expect(first.ran).toMatchObject({ model: sol, effort: 'high' });
  expect(f.sets()).toEqual([
    ['model', sol],
    ['thinking_effort', 'high'],
  ]);
  const named = await run(f.app, 'named', { model: current, effort: 'low' });
  expect(named.ran).toMatchObject({ model: current, effort: 'low' });
  await save(f.app, { effort: 'low' });
  expect((await run(f.app, 'resumed', undefined, first.taskId)).ran).toMatchObject({
    effort: 'low',
  });
  await save(f.app, {});
  const before = f.sets().length;
  expect((await run(f.app, 'default again')).ran).toMatchObject({ model: current });
  expect(f.sets()).toHaveLength(before);
  await save(f.app, { model: sol });
  f.app.close();
  expect((await run(f.open(), 'after restart')).ran).toMatchObject({ model: sol });
});

test('a saved model that is gone fails the task instead of switching', async () => {
  const f = fixture();
  await save(f.app, { model: 'openrouter/openai/gpt-6.2' });
  const result = await run(f.app, 'gone');
  expect(result.state).toBe('failed');
  expect(result.rejectionDetail).toMatchObject({
    setting: 'model',
    reason: 'unavailable',
    requested: 'openrouter/openai/gpt-6.2',
    saved: true,
  });
  expect(f.methods()).not.toContain('session/prompt');
});

test('connected agents can neither read nor change the settings', async () => {
  const f = fixture();
  const token = createToken(f.options, 'connected', true);
  const headers = {
    Authorization: `Bearer ${token}`,
    Origin: new URL(f.app.url).origin,
    'Content-Type': 'application/json',
  };
  const requests = [
    ['GET', '/v1/settings/agent-models'],
    ['PUT', '/v1/settings/agent-models'],
    ['POST', '/v1/settings/agent-options'],
  ] as const;
  for (const [method, path] of requests) {
    const reply = await fetch(new URL(path, f.app.url), {
      method,
      headers,
      ...(method === 'GET' ? {} : { body: '{"agent":"worker","preference":{}}' }),
    });
    expect([401, 403]).toContain(reply.status);
  }
  const unconfirmed = await fetch(new URL('/v1/settings/agent-options', f.app.url), {
    method: 'POST',
    body: '{"agent":"worker"}',
  });
  expect(unconfirmed.status).toBe(403);
  expect(f.calls()).toEqual([]);
  const refused = await api(f.app, '/v1/settings/agent-options', 'POST', { agent: 'fixed' });
  expect(refused.status).toBe(409);
});
