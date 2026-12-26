import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { taskText } from '@ovh/core';
import type { ExternalAgentResult, TaskId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import lists from '../fixtures/acp-model-options.json';
import { waitAgentTask } from './agent-wait';
import { rpc } from './mcp-helper';

interface Call {
  method: string;
  params: { configId?: string; value?: string; prompt?: unknown };
}

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture(agent = 'pi', quirk = '', profile = '') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-acp-model-')));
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
${profile}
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
  const sets = () =>
    calls()
      .filter(({ method }) => method === 'session/set_config_option')
      .map(({ params }) => [params.configId, params.value]);
  const prompts = () => calls().filter(({ method }) => method === 'session/prompt').length;
  return { app: open(), open, options, calls, sets, prompts };
}

type App = ReturnType<typeof start>;
async function run(app: App, key: string, choice?: object, resumeTaskId?: TaskId) {
  const { taskId } = app.agents.submit('worker', taskText(key), key, [], {
    ...(choice ? { choice } : {}),
    ...(resumeTaskId ? { resumeTaskId } : {}),
  });
  await waitAgentTask(app.store, taskId, 'completed', 'failed');
  return app.agents.result(taskId);
}

const sol = 'openrouter/openai/gpt-6.2-sol';
/** What the Pi peer runs before anything is set. */
const current = lists.pi.models[0]!.value;

for (const [agent, id] of [
  ['pi', sol],
  ['opencode', sol],
  ['goose', 'openai/gpt-6.2-sol'],
] as const) {
  test(`${agent}: a spoken model and effort are set, model first, and reported`, async () => {
    const f = fixture(agent);
    const result = await run(f.app, 'named', { model: 'GPT 6.2 Sol', effort: 'High' });
    expect(result).toMatchObject({ state: 'completed', ran: { model: id, effort: 'high' } });
    expect(result.ran?.modelName).toContain('GPT-6.2 Sol');
    expect(f.sets().slice(-2)).toEqual([
      ['model', id],
      ['thinking_effort', 'high'],
    ]);
  });
}

test('without a choice nothing is set and the report names what the agent runs', async () => {
  const f = fixture();
  const result = await run(f.app, 'plain');
  expect(result.ran).toMatchObject({ model: current, effort: 'medium' });
  expect(f.sets()).toEqual([]);
});

test('an unclear or unknown name ends the task before any prompt and offers candidates', async () => {
  const f = fixture();
  const unclear = await run(f.app, 'unclear', { model: 'ChatGPT 6.2' });
  expect(unclear).toMatchObject({
    state: 'failed',
    rejectionCode: 'session_settings_unavailable',
    rejectionDetail: { reason: 'ambiguous', setting: 'model', requested: 'ChatGPT 6.2', total: 8 },
  });
  expect(unclear.rejectionDetail?.candidates).toHaveLength(5);
  expect(unclear.ran).toBeUndefined();
  const unknown = await run(f.app, 'unknown', { model: 'Nova 12' });
  expect(unknown).toMatchObject({ state: 'failed', rejectionDetail: { reason: 'unavailable' } });
  const effort = await run(f.app, 'effort', { effort: 'turbo' });
  expect(effort).toMatchObject({
    state: 'failed',
    rejectionCode: 'session_settings_unavailable',
    rejectionDetail: { setting: 'effort', reason: 'unavailable', total: 4 },
  });
  expect(f.sets()).toEqual([]);
  expect(f.prompts()).toBe(0);
});

for (const [quirk, choice, reported] of [
  ['off', { effort: 'high' }, 'off'],
  ['ignores', { model: 'GPT 6.2 Sol' }, current],
] as const) {
  test(`a value the agent does not confirm sends no prompt: ${quirk}`, async () => {
    const f = fixture('pi', quirk);
    const result = await run(f.app, quirk, choice);
    expect(result).toMatchObject({
      state: 'failed',
      rejectionCode: 'session_settings_failed',
      rejectionDetail: { reason: 'unconfirmed', reported },
    });
    expect(f.prompts()).toBe(0);
  });
}

test('a named model that a later setting replaces sends no prompt', async () => {
  const f = fixture('pi', 'resets');
  const result = await run(f.app, 'reset', { model: 'GPT 6.2 Sol', effort: 'high' });
  expect(result).toMatchObject({
    state: 'failed',
    rejectionCode: 'session_settings_failed',
    rejectionDetail: { setting: 'model', reason: 'unconfirmed', reported: current },
  });
  expect(f.prompts()).toBe(0);
});

test('the list read again after a refusal stays readable', async () => {
  const f = fixture('goose');
  const result = await run(f.app, 'refused', { model: 'Nova 12' });
  expect(result.rejectionDetail?.reason).toBe('unavailable');
  expect(JSON.stringify(f.app.agents.acpResult(result.taskId))).toContain('openai/gpt-6.2-sol');
}, 15_000);

test('goose without a provider says what to set and gets no prompt', async () => {
  const f = fixture('goose', 'unset');
  const result = await run(f.app, 'unset');
  expect(result).toMatchObject({ state: 'failed', rejectionCode: 'agent_setup_missing' });
  expect(result.rejectionMessage).toContain('goose configure');
  expect(f.prompts()).toBe(0);
});

test('an agent without a choice says so and runs nothing else', async () => {
  const f = fixture('pi', 'none');
  const result = await run(f.app, 'none', { model: 'GPT 6.2 Sol' });
  expect(result).toMatchObject({
    state: 'failed',
    rejectionDetail: { reason: 'unsupported', candidates: [], total: 0 },
  });
  expect(f.prompts()).toBe(0);
  expect(await run(f.app, 'plain')).toMatchObject({
    state: 'completed',
    ran: { model: 'not reported', effort: 'not reported' },
  });
});

test('a short first list is completed by the pushed update', async () => {
  const f = fixture('goose', 'pushes');
  const result = await run(f.app, 'pushed', { model: 'GPT 6.2 Sol' });
  expect(result).toMatchObject({ state: 'completed', ran: { model: 'openai/gpt-6.2-sol' } });
  expect(f.sets()).toEqual([['model', 'openai/gpt-6.2-sol']]);
});

test('a short first list without an update is read again before anything is refused', async () => {
  const f = fixture('goose');
  const result = await run(f.app, 'silent', { model: 'GPT 6.2 Sol' });
  expect(result).toMatchObject({ state: 'completed', ran: { model: 'openai/gpt-6.2-sol' } });
  expect(f.sets()).toEqual([
    ['model', 'openai/gpt-6-luna'],
    ['model', 'openai/gpt-6.2-sol'],
  ]);
}, 15_000);

test('the task choice wins over the profile and the report follows the agent', async () => {
  const f = fixture(
    'pi',
    'switches',
    `[profile.agents.worker.acpSession]
model="openrouter/openai/gpt-6-luna"
options={model="openrouter/openai/gpt-6-luna", thinking_effort="low"}`,
  );
  const result = await run(f.app, 'own', { model: 'GPT 6.2 Sol', effort: 'medium' });
  expect(result).toMatchObject({ state: 'completed', ran: { model: sol, effort: 'high' } });
  expect(f.sets()).toEqual([['model', sol]]);
});

test('continuing keeps the choice, a new name replaces it, and a retry must match', async () => {
  const f = fixture();
  const first = await run(f.app, 'first', { model: 'GPT 6.2 Sol', effort: 'high' });
  f.app.close();
  const app = f.open();
  const next = await run(app, 'next', undefined, first.taskId);
  expect(next).toMatchObject({ state: 'completed', ran: { model: sol, effort: 'high' } });
  const changed = await run(app, 'changed', { effort: 'low' }, first.taskId);
  expect(changed).toMatchObject({ ran: { model: sol, effort: 'low' } });
  const retry = (choice: object) =>
    app.agents.submit('worker', taskText('first'), 'first', [], { choice });
  expect(retry({ model: 'GPT 6.2 Sol', effort: 'high' }).taskId).toBe(first.taskId);
  expect(() => retry({ model: 'GPT 6.2 Astra', effort: 'high' })).toThrow('Idempotency');
  expect(() => retry({ model: 'GPT 6.2 Sol', effort: 'low' })).toThrow('Idempotency');
});

test('waiting tasks keep their own choices', async () => {
  const f = fixture('pi', '', 'maxConcurrentTasks=1');
  const [one, two] = await Promise.all([
    run(f.app, 'one', { model: 'GPT 6.2 Sol' }),
    run(f.app, 'two', { model: 'GPT 6.2 Astra' }),
  ]);
  expect(one.ran?.model).toBe(sol);
  expect(two.ran?.model).toBe('openrouter/openai/gpt-6.2-astra');
});

test('choices waiting in the queue stay apart after a restart', async () => {
  const f = fixture('pi', 'hold', 'maxConcurrentTasks=1');
  const submit = (app: App, key: string, model: string) =>
    app.agents.submit('worker', taskText(key), key, [], { choice: { model } });
  submit(f.app, 'held', 'GPT 6.2 Sol');
  const two = submit(f.app, 'two', 'GPT 6.2 Astra');
  const three = submit(f.app, 'three', 'GPT 6.2 Sol');
  await waitAgentTask(f.app.store, three.taskId, 'queued');
  f.app.close();
  const app = f.open();
  expect(app.store.record(two.taskId)).toMatchObject({
    data: { choice: { model: 'GPT 6.2 Astra' } },
  });
  expect(submit(app, 'two', 'GPT 6.2 Astra').taskId).toBe(two.taskId);
  expect(submit(app, 'three', 'GPT 6.2 Sol').taskId).toBe(three.taskId);
  expect(() => submit(app, 'two', 'GPT 6.2 Sol')).toThrow('Idempotency');
});

test('the voice and typed tool and the MCP job tool pass the choice on', async () => {
  const f = fixture();
  const spoken = await f.app.tools.invoke('agent_submit', {
    agent: 'worker',
    prompt: 'spoken',
    idempotency_key: 'spoken',
    model: 'GPT 6.2 Sol',
    effort: null,
  });
  const headers = { Authorization: `Bearer ${createToken(f.options, 'mcp-choice', true)}` };
  const outside = await rpc(
    f.app.url,
    'tools/call',
    {
      name: 'agent_submit',
      arguments: {
        agent: 'worker',
        prompt: 'outside',
        idempotency_key: 'outside',
        model: null,
        effort: 'high',
      },
    },
    false,
    headers,
  );
  const ids = [
    (JSON.parse(spoken.text) as { result: { taskId: TaskId } }).result.taskId,
    (outside.result['structuredContent'] as ExternalAgentResult).taskId,
  ] as const;
  for (const id of ids) await waitAgentTask(f.app.store, id, 'completed');
  expect(f.app.agents.result(ids[0]).ran).toMatchObject({ model: sol, effort: 'medium' });
  expect(f.app.agents.result(ids[1]).ran).toMatchObject({ model: current, effort: 'high' });
});

test('an outside sender names model and effort and reads what ran', async () => {
  const f = fixture();
  const token = createToken(f.options, 'choice-test', true);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const submit = await fetch(f.app.url + '/v1/agents/submit', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      agent: 'worker',
      prompt: 'external',
      idempotency_key: 'external',
      model: 'GPT 6.2 Sol',
      effort: 'low',
    }),
  });
  const accepted = (await submit.json()) as ExternalAgentResult;
  await waitAgentTask(f.app.store, accepted.taskId, 'completed');
  const reply = await rpc(
    f.app.url,
    'tools/call',
    { name: 'agent_status', arguments: { task_id: accepted.taskId } },
    false,
    headers,
  );
  expect(reply.result['structuredContent']).toMatchObject({ ran: { model: sol, effort: 'low' } });
});
