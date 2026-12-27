import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import type {
  AgentEvent,
  AgentId,
  Artifact,
  ConversationSelection,
  ConversationView,
  JsonValue,
  ModelTurn,
  SessionId,
  Snapshot,
  TaskId,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { taskServer } from './mcp-task-peer';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

/** Longer than one result page, with marks a model retyping it would change. */
const long = Array.from(
  { length: 400 },
  (_, line) => `${line}. The "park" gets shade – twelve trees, 35 °C 🌳`,
).join('\n');

const profile = (adapter: string) => `[profile.approvals]
mode="auto"
[profile.live]
adapter="${adapter}"
`;
const gpt = `${profile('gpt-live')}[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
`;

const noFields = {
  id: null,
  title: null,
  text: null,
  edits: null,
  revision: null,
  result_id: null,
  offset: null,
};
const open = (fields: Record<string, JsonValue>) => ({ action: 'open', ...noFields, ...fields });

type Runtime = ReturnType<typeof start>;
function app(runtime: Runtime) {
  cleanup.push(() => runtime.close());
  const request = (path: string, method = 'GET', body?: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const read = async <T>(path: string, method = 'GET', body?: JsonValue) => {
    const response = await request(path, method, body);
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  };
  const session = () => runtime.messages.ports.sessionId;
  const conversation = (id: SessionId) => runtime.store.session(id).conversationId;
  return {
    runtime,
    request,
    session,
    artifact: (id: string) => read<Artifact>(`v1/artifacts/${id}`),
    change: (id: string, action: 'open' | 'close') =>
      read<Artifact>(`v1/artifacts/${id}`, 'POST', { action }),
    undo: (id: string, revision: number) =>
      request(`v1/artifacts/${id}`, 'POST', { action: 'undo', revision }),
    view: (id: SessionId) => read<ConversationView>(`v1/conversations/${conversation(id)}`),
    snapshot: () => read<Snapshot>('v1/session'),
    other: () => read<ConversationSelection>('v1/conversations', 'POST'),
    conversation,
  };
}

/** Resolves once the store holds what the test waits for. */
function until<T>(runtime: Runtime, read: () => T | undefined): Promise<T> {
  const found = read();
  if (found !== undefined) return Promise.resolve(found);
  return new Promise((resolve) => {
    const stop = runtime.store.subscribe(() => {
      const value = read();
      if (value === undefined) return;
      stop();
      resolve(value);
    });
  });
}

function gptCall(peer: ReturnType<typeof provider>) {
  return async (id: string, name: string, input: JsonValue) => {
    const output = peer.result(id);
    peer.call(id, name, input);
    const { external } = JSON.parse((await output).item.output) as { external: { text: string } };
    return outcome(external);
  };
}

function gptApp() {
  const options = workspace(gpt);
  const server = taskServer({ answer: long, omitStructured: true });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
idempotency_keys={ask_session="request_id"}
url="${server.url}mcp"
`,
  );
  const peer = provider();
  const s = app(start(options, { liveSockets: peer.factory }));
  return { ...s, peer, server, call: gptCall(peer) };
}

test('GPT-Live opens a long remote MCP result by its call ID, character for character', async () => {
  const s = gptApp();
  const { runtime, call } = s;
  await runtime.mcp.load('sessions');
  await client(runtime.url, cleanup);
  expect(JSON.stringify(s.peer.requests)).toContain('"name":"artifact"');

  await call('ask', 'mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify({ name: 'research', text: 'Draft it' }),
  });
  const remoteState = (call: { data: unknown }) =>
    (call.data as { remoteTask?: { state: string } }).remoteTask?.state;
  const source = runtime.store.calls(s.session()).find(remoteState)!;
  const early = await call('early', 'artifact', open({ title: 'Draft', result_id: source.id }));
  expect(early).toMatchObject({ status: 'failed', result: { code: 'result_unavailable' } });
  s.server.set('completed');
  await until(runtime, () =>
    runtime.store
      .calls(s.session())
      .find((call) => call.id === source.id && remoteState(call) === 'completed'),
  );

  const shown = await call('show', 'artifact', open({ title: 'Draft', result_id: source.id }));
  const { artifactId } = shown.result as { artifactId: string };
  expect(shown).toMatchObject({ status: 'succeeded', result: { revision: 1 } });
  expect(shown.result).toEqual({ artifactId, revision: 1 });
  expect((await s.artifact(artifactId)).data).toMatchObject({
    title: 'Draft',
    text: long,
    changedBy: { kind: 'model' },
  });
  const row = runtime.store.conversations
    .history(s.session())
    .find(({ toolEvent }) => toolEvent?.artifactId === artifactId);
  expect(row?.toolEvent).toMatchObject({ kind: 'tool_result', title: 'Draft', state: 'completed' });

  // The user closes it. It stays closed on every read until something opens it.
  expect((await s.change(artifactId, 'close')).state).toBe('closed');
  expect((await s.snapshot()).artifact).toBeUndefined();
  expect((await s.view(s.session())).artifact).toBeUndefined();
  expect((await s.change(artifactId, 'open')).state).toBe('open');
  expect((await s.snapshot()).artifact?.data.text).toBe(long);
  expect((await s.view(s.session())).artifact?.id).toBe(artifactId as Artifact['id']);

  // Opening by ID is also how the model reads it.
  expect(await call('read', 'artifact', open({ id: artifactId }))).toMatchObject({
    result: { title: 'Draft', text: long.slice(0, 16_000), nextOffset: 16_000, revision: 1 },
  });
  expect(
    await call('close', 'artifact', { action: 'close', ...noFields, id: artifactId }),
  ).toMatchObject({ result: { state: 'closed' } });
  expect((await s.request('v1/artifacts/art_00000000000000000000000000')).status).toBe(404);
  expect((await s.request('v1/artifacts/nothing')).status).toBe(400);
});

test('the version a screen had in sight only rises and changes nothing else', async () => {
  const s = gptApp();
  const made = await s.request('v1/artifacts', 'POST', {
    conversation_id: s.conversation(s.session()),
    title: 'Planting plan',
    text: 'Two oaks.',
  });
  const { id } = (await made.json()) as Artifact;
  const seen = async (revision: number) => {
    const response = await s.request(`v1/artifacts/${id}`, 'POST', { action: 'seen', revision });
    expect(response.status).toBe(200);
    return ((await response.json()) as Artifact).data;
  };
  const before = (await s.artifact(id)).data;
  expect(before.seenRevision).toBeUndefined();
  expect((await s.request(`v1/artifacts/${id}`, 'POST', { action: 'seen' })).status).toBe(400);
  // A screen cannot have seen a version that does not exist yet.
  expect(await seen(5)).toEqual({ ...before, seenRevision: 1 });
  const edit = { revision: 1, edits: [{ old: 'Two', new: 'Three' }] };
  expect((await s.request(`v1/artifacts/${id}`, 'PATCH', edit)).status).toBe(200);
  const changed = (await s.artifact(id)).data;
  expect(changed).toMatchObject({ revision: 2, seenRevision: 1, previous: 'Two oaks.' });
  expect(await seen(2)).toEqual({ ...changed, seenRevision: 2 });
  expect((await seen(1)).seenRevision).toBe(2);
  expect((await s.undo(id, 2)).status).toBe(200);
  expect((await s.artifact(id)).data).toMatchObject({ revision: 3, seenRevision: 2 });
});

test('nothing of a viewed conversation reaches a call in another one', async () => {
  const s = gptApp();
  const { runtime, call, peer } = s;
  await client(runtime.url, cleanup);
  const first = s.session();
  const shown = await call('show', 'artifact', open({ title: 'Private', text: 'Only in A' }));
  const { artifactId } = shown.result as { artifactId: string };

  const second = (await s.other()).conversation.sessionId;
  const before = peer.requests.length;
  await client(runtime.url, cleanup);
  expect(peer.requests.length).toBeGreaterThan(before);
  await s.change(artifactId, 'close');
  await s.change(artifactId, 'open');
  expect(await call('foreign', 'artifact', open({ id: artifactId }))).toMatchObject({
    status: 'failed',
    result: { code: 'not_found' },
  });
  expect(JSON.stringify(peer.requests.slice(before))).not.toContain('Only in A');
  expect(runtime.store.artifacts.current(second)).toBeUndefined();
  expect(runtime.store.snapshot(second).artifact).toBeUndefined();
  expect((await s.view(first)).artifact?.data.text).toBe('Only in A');
});

class FinishingAgent extends FakeAgent {
  private listener: ((event: AgentEvent) => void) | undefined;
  override subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listener = listener;
    return () => (this.listener = undefined);
  }
  finish(agentId: AgentId, taskId: TaskId, output: string): void {
    this.listener?.({ type: 'completed', agentId, taskId, backendGen: 1, output });
  }
}

test('Gemini opens a long local agent result by its task ID, character for character', async () => {
  let agent!: FinishingAgent;
  let agentId!: AgentId;
  const peer = geminiPeer();
  const options = workspace(`${profile('gemini-live')}[profile.agents.worker]
backend="finishing"
`);
  const s = app(
    start(options, {
      liveSockets: peer.factory,
      agents: {
        backends: new Map([
          [
            'finishing',
            ({ id }) => {
              agentId = id;
              agent = new FinishingAgent(id);
              return { backend: agent, connect: () => Promise.resolve() };
            },
          ],
        ]),
      },
    }),
  );
  await client(s.runtime.url, cleanup);
  expect(JSON.stringify(peer.frames[0])).toContain('"name":"artifact"');
  const call = async (id: string, name: string, args: JsonValue) => {
    const output = peer.result(id);
    peer.call({ id, name, args });
    return (await output).response.output;
  };
  const submitted = await call('submit', 'agent_submit', {
    agent: 'worker',
    prompt: 'Write the draft',
    idempotency_key: 'draft',
  });
  const { taskId } = submitted.result as { taskId: TaskId };
  agent.finish(agentId, taskId, long);
  await until(s.runtime, () =>
    s.runtime.store.record(taskId)?.state === 'completed' ? true : undefined,
  );
  const shown = await call('show', 'artifact', open({ title: 'Draft', result_id: taskId }));
  const { artifactId } = shown.result as { artifactId: string };
  expect((await s.artifact(artifactId)).data.text).toBe(long);
});

const edits = [
  { old: 'twelve trees, 35 °C 🌳\n1.', new: 'zehn Bäume, 35 °C 🌳\n1.' },
  { old: '399. The', new: '399. Our' },
];
const revised = long
  .replace(edits[0]!.old, () => edits[0]!.new)
  .replace(edits[1]!.old, () => edits[1]!.new);

test('GPT-Live edits in place with nested edits, and the call hears of an undo silently', async () => {
  const s = gptApp();
  const { runtime, call, peer } = s;
  await client(runtime.url, cleanup);
  const shown = await call('show', 'artifact', open({ title: 'Draft', text: long }));
  const { artifactId } = shown.result as { artifactId: string };
  const edit = { action: 'edit', ...noFields, id: artifactId, revision: 1, edits };
  const changed = await call('edit', 'artifact', edit);
  expect(changed).toMatchObject({ status: 'succeeded' });
  expect(changed.result).toEqual({ artifactId, revision: 2 });
  expect((await s.artifact(artifactId)).data).toMatchObject({
    text: revised,
    previous: long,
    changedBy: { kind: 'model' },
  });
  expect(await call('again', 'artifact', edit)).toMatchObject({
    status: 'failed',
    result: { code: 'stale_revision', revision: 2 },
  });
  expect((await s.snapshot()).artifact?.data.revision).toBe(2);

  const before = peer.requests.length;
  const undone = await s.undo(artifactId, 2);
  expect(undone.status).toBe(200);
  expect(await undone.json()).toMatchObject({
    data: { text: long, revision: 3, changedBy: { kind: 'user' } },
  });
  // A long text is named with its new revision. The model reads it with open.
  const told = () =>
    peer.requests
      .slice(before)
      .filter(({ type }) => type === 'session.thinking.append')
      .map(({ content }) => {
        const { external } = JSON.parse(content as string) as { external: { text: string } };
        return JSON.parse(external.text) as { artifact?: object };
      });
  await until(runtime, () => (told().length ? true : undefined));
  expect(told()[0]!.artifact).toEqual({
    id: artifactId,
    title: 'Draft',
    revision: 3,
    changedBy: { kind: 'user' },
    textOmitted: true,
  });
  expect(peer.requests.slice(before).map(({ type }) => type)).not.toContain('response.create');

  expect((await s.undo(artifactId, 2)).status).toBe(409);
  expect((await s.undo(artifactId, 3)).status).toBe(409);
  const bare = await s.request(`v1/artifacts/${artifactId}`, 'POST', { action: 'undo' });
  expect(bare.status).toBe(400);
});

test('Gemini sends nested edits and takes its own change back', async () => {
  const peer = geminiPeer();
  const s = app(start(workspace(profile('gemini-live')), { liveSockets: peer.factory }));
  await client(s.runtime.url, cleanup);
  const declarations = JSON.stringify(peer.frames[0]);
  expect(declarations).toContain('"edits"');
  expect(declarations).toContain('"required":["old","new"]');
  const call = async (id: string, args: JsonValue) => {
    const output = peer.result(id);
    peer.call({ id, name: 'artifact', args });
    return (await output).response.output;
  };
  const shown = await call('show', open({ title: 'Draft', text: long }));
  const { artifactId } = shown.result as { artifactId: string };
  await call('edit', { action: 'edit', ...noFields, id: artifactId, revision: 1, edits });
  expect((await s.artifact(artifactId)).data.text).toBe(revised);
  await call('undo', { action: 'undo', ...noFields, id: artifactId, revision: 2 });
  expect((await s.artifact(artifactId)).data.text).toBe(long);
});

test('Gemini gets the restored wording after an answer that an undo interrupted', async () => {
  const peer = geminiPeer();
  const s = app(start(workspace(profile('gemini-live')), { liveSockets: peer.factory }));
  await client(s.runtime.url, cleanup);
  const call = async (id: string, args: JsonValue) => {
    const output = peer.result(id);
    peer.call({ id, name: 'artifact', args });
    return (await output).response.output;
  };
  const shown = await call('show', open({ title: 'Draft', text: 'The old wording.' }));
  const { artifactId } = shown.result as { artifactId: string };
  const edit = { action: 'edit', ...noFields, id: artifactId, revision: 1 };
  await call('edit', { ...edit, edits: [{ old: 'old', new: 'new' }] });

  peer.emit({ event_type: 'output.audio.start', stream_id: 'out' });
  const before = peer.frames.length;
  expect((await s.undo(artifactId, 2)).status).toBe(200);
  // The end of the answer also refreshes the state, which names the text only.
  peer.status('idle');
  const sent = () => JSON.stringify(peer.inputs(before));
  // The input reaches this peer through the page, after the server recorded it.
  for (let tries = 0; !sent().includes('revision') && tries < 400; tries++) await Bun.sleep(5);
  await Bun.sleep(50);
  expect(sent()).toContain('The old wording.');
});

test('a typed turn opens a text and the next turn knows it', async () => {
  const turns: ModelTurn[] = [];
  const input = open({ title: 'Invitation', text: 'Come on Saturday.' });
  const s = app(
    start(workspace(profile('fake')), {
      textModel: {
        turn(turn) {
          turns.push(turn);
          return Promise.resolve(
            turns.length === 1
              ? {
                  text: '',
                  toolCalls: [{ id: 'show', name: 'artifact', input }],
                  finish: 'tools' as const,
                }
              : { text: 'It is shown.', toolCalls: [], finish: 'stop' as const },
          );
        },
      },
    }),
  );
  const path = `v1/conversations/${s.conversation(s.session())}/messages`;
  const send = async (text: string) => {
    const response = await s.request(path, 'POST', { text });
    expect(response.status).toBe(200);
    const { id } = (await response.json()) as TypedMessage;
    return until(s.runtime, () => {
      const current = s.runtime.store.typed.get(id);
      return current && !['queued', 'running'].includes(current.state) ? current : undefined;
    });
  };
  expect(await send('Show me the invitation')).toMatchObject({ state: 'completed' });
  expect(turns[0]!.tools.map(({ name }) => name)).toContain('artifact');
  expect((await s.snapshot()).artifact?.data).toMatchObject({ text: 'Come on Saturday.' });
  await send('What is on screen?');
  expect(turns.at(-1)!.summary?.text).toContain('"text":"Come on Saturday."');
  const id = (await s.snapshot()).artifact!.id;
  const current = s.runtime.store.artifacts.current(s.session())!;
  s.runtime.store.artifacts.change(
    current,
    { revision: 1, edits: [{ old: 'Saturday', new: 'Sunday' }] },
    { kind: 'model' },
  );
  expect((await s.undo(id, 2)).status).toBe(200);
  await send('And now?');
  expect(turns.at(-1)!.summary?.text).toContain('"revision":3');
  expect(turns.at(-1)!.summary?.text).toContain('"changedBy":{"kind":"user"}');
});
