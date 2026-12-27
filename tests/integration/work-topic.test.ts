import { afterEach, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  Artifact,
  ConversationArtifacts,
  ConversationView,
  ExternalAgentResult,
  InboxKind,
  InboxPage,
  TaskId,
} from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { textPdf } from '../fixtures/documents';
import { startTestRuntime } from '../fixtures/runtime';
import { waitAgentTask } from './agent-wait';
import { rpc } from './mcp-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const topic = 'Kitchen renovation';

function installation() {
  const options = workspace();
  const document = join(options.root, 'plan.pdf');
  writeFileSync(document, textPdf('The tiles are ordered.'));
  writeFileSync(
    join(options.home, 'config.toml'),
    `config_version=1
[profile.live]
adapter="fake"
[profile.approvals]
mode="auto"
[profile.agent_jobs]
agents=["worker"]
require_idle_voice=false
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-topic-peer.mjs'), document])}
`,
  );
  const bearer = createToken(options, 'planner', true);
  return { options, headers: { Authorization: `Bearer ${bearer}` } };
}

function start({ options, headers }: ReturnType<typeof installation>) {
  const app = startTestRuntime(options);
  cleanup.push(() => app.close());
  const rest = (path: string, body?: object, sender = true) =>
    fetch(new URL(path, app.url), {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(sender ? headers : { 'Idempotency-Key': crypto.randomUUID() }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const tool = async (name: string, args: object) => {
    const reply = await rpc(app.url, 'tools/call', { name, arguments: args }, false, headers);
    return {
      view: reply.result?.['structuredContent'] as Record<string, unknown>,
      failed: Boolean(reply.error) || reply.result?.['isError'] === true,
    };
  };
  const local = async <T>(path: string) => (await (await rest(path, undefined, false)).json()) as T;
  const conversation = () => conversationId(app.messages.ports.sessionId);
  const submit = async (key: string, more: object = {}) => {
    const { view } = await tool('agent_submit', {
      agent: 'worker',
      prompt: key,
      idempotency_key: key,
      ...more,
    });
    return view as unknown as ExternalAgentResult;
  };
  const task = (id: string) => app.store.record(id)!.data as { topic?: string };
  const done = async (id: string) => waitAgentTask(app.store, id as TaskId, 'completed');
  const history = async (id = conversation()) =>
    (await local<ConversationView>(`v1/conversations/${id}`)).entries.filter(
      ({ toolEvent }) => toolEvent?.kind === 'agent_call' || toolEvent?.kind === 'agent_result',
    );
  const texts = async (id = conversation()) =>
    (await local<ConversationArtifacts>(`v1/conversations/${id}/artifacts`)).artifacts;
  const inbox = async (kind: InboxKind) => (await local<InboxPage>(`v1/inbox?kind=${kind}`)).items;
  /** The file that a task returned gets its artifact a moment after the result. */
  const files = async (id = conversation()) => {
    for (let tries = 0; tries < 500; tries++) {
      const found = (await texts(id)).filter(({ file }) => file);
      if (found.length) return found;
      await Bun.sleep(10);
    }
    throw new Error('No result file');
  };
  return { app, rest, tool, local, conversation, submit, task, done, history, texts, inbox, files };
}

test('a topic of MCP and REST shows with the task, its result and its file', async () => {
  const s = start(installation());
  const first = await s.submit('first', { topic: '  Kitchen   renovation ' });
  await s.done(first.taskId);
  expect(s.task(first.taskId).topic).toBe(topic);
  expect(await s.history()).toMatchObject([{ topic }, { topic }]);
  expect(await s.inbox('result')).toMatchObject([{ kind: 'result', topic }]);
  expect(await s.files()).toMatchObject([{ topic }]);
  // Nothing is copied: the file keeps none of its own.
  const [file] = await s.files();
  expect((await s.local<Artifact>(`v1/artifacts/${file!.id}`)).data).not.toHaveProperty('topic');

  const posted = await s.rest('v1/agents/submit', {
    agent: 'worker',
    prompt: 'second',
    idempotency_key: 'second',
    topic: 'Bathroom',
  });
  const second = (await posted.json()) as ExternalAgentResult;
  await s.done(second.taskId);
  expect(s.task(second.taskId).topic).toBe('Bathroom');
});

test('texts and files take a topic of their own over MCP and REST', async () => {
  const s = start(installation());
  const text = { conversation_id: s.conversation(), title: 'Tile order', text: 'Grey.' };
  const made = await s.tool('artifact_create', { ...text, topic: ' Kitchen  renovation ' });
  expect(made.failed).toBe(false);
  const posted = await s.rest('v1/artifacts', { ...text, title: 'Paint', topic: 'Bathroom' });
  expect(posted.status).toBe(200);
  expect(await s.texts()).toMatchObject([{ topic: 'Bathroom' }, { topic }]);
  expect(await s.inbox('artifact')).toMatchObject([{ topic: 'Bathroom' }, { topic }]);
  const id = made.view['artifact_id'] as string;
  expect((await s.local<Artifact>(`v1/artifacts/${id}`)).data.topic).toBe(topic);
  // A change keeps it.
  await s.tool('artifact_edit', { artifact_id: id, revision: 1, text: 'White.' });
  expect((await s.local<Artifact>(`v1/artifacts/${id}`)).data.topic).toBe(topic);
});

test('without a topic nothing carries one', async () => {
  const s = start(installation());
  const made = await s.submit('plain');
  await s.done(made.taskId);
  await s.tool('artifact_create', { conversation_id: s.conversation(), title: 'A', text: 'B' });
  await s.files();
  const reads = [
    s.app.store.record(made.taskId),
    await s.history(),
    await s.texts(),
    await s.inbox('result'),
    await s.inbox('artifact'),
  ];
  expect(JSON.stringify(reads)).not.toContain('"topic"');
});

test('too long and multiline topics are rejected, and so is another topic under one key', async () => {
  const s = start(installation());
  const task = { agent: 'worker', prompt: 'Go', idempotency_key: 'go' };
  const text = { conversation_id: s.conversation(), title: 'A', text: 'B', idempotency_key: 'a' };
  const routes = [
    ['agent_submit', 'v1/agents/submit', task],
    ['artifact_create', 'v1/artifacts', text],
  ] as const;
  for (const [name, path, body] of routes) {
    for (const bad of [{ topic: 'a'.repeat(81) }, { topic: 'two\nlines' }, { topic: ' ' }]) {
      expect((await s.tool(name, { ...body, ...bad })).failed).toBe(true);
      expect((await s.rest(path, { ...body, ...bad })).status).toBe(400);
    }
    const first = await s.rest(path, { ...body, topic });
    expect(first.status).toBe(200);
    expect((await s.rest(path, { ...body, topic })).status).toBe(200);
    expect((await s.rest(path, { ...body, topic: 'Bathroom' })).status).toBe(409);
    expect((await s.rest(path, body)).status).toBe(409);
    expect((await s.tool(name, { ...body, topic: 'Bathroom' })).failed).toBe(true);
  }
});

test('a late result keeps its topic in its own conversation, also after a restart', async () => {
  const installed = installation();
  const s = start(installed);
  const origin = s.conversation();
  const go = join(installed.options.root, 'go');
  const made = await s.submit('late', { prompt: `wait ${go}`, topic });
  expect((await s.rest('v1/conversations', {}, false)).status).toBe(200);
  expect(s.conversation()).not.toBe(origin);
  expect(existsSync(go)).toBe(false);
  writeFileSync(go, '');
  await s.done(made.taskId);
  expect((await s.history(origin)).at(-1)).toMatchObject({ topic });
  expect(await s.history()).toEqual([]);
  expect(await s.inbox('result')).toMatchObject([{ topic }]);
  await s.files(origin);
  s.app.close();

  const again = start(installed);
  expect(await again.history(origin)).toMatchObject([{ topic }, { topic }]);
  expect(await again.files(origin)).toMatchObject([{ topic }]);
  expect(await again.inbox('result')).toMatchObject([{ topic }]);
  // A continuation has the topic it was given, never the one of the task before it.
  const resume = { resume_task_id: parseId('task', made.taskId), conversation_id: origin };
  const plain = await again.submit('continue', resume);
  await again.done(plain.taskId);
  expect(again.task(plain.taskId)).not.toHaveProperty('topic');
  const named = await again.submit('continue again', { ...resume, topic: 'Bathroom' });
  await again.done(named.taskId);
  expect(again.task(named.taskId).topic).toBe('Bathroom');
});
