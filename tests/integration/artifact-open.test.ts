import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import type {
  Artifact,
  ConversationSelection,
  ConversationView,
  InboxPage,
  JsonValue,
  Snapshot,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const gpt = `[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
`;

type Options = ReturnType<typeof workspace>;
type Reply = Record<string, JsonValue>;

function app(options: Options, ports: Parameters<typeof start>[1], sender = 'content-agent') {
  const token = createToken(options, sender);
  const runtime = start(options, ports);
  cleanup.push(() => runtime.close());
  const send = (path: string, method: string, body?: JsonValue, bearer?: string) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(path === 'v1/conversations' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
        Accept: 'application/json, text/event-stream',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const tool = async (name: string, args: JsonValue) => {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const response = await send('mcp', 'POST', call, token);
    const body = (await response.json()) as {
      result?: { structuredContent: Reply; isError: boolean };
      error?: { message: string };
    };

    const meta = { isError: body.result?.isError, ...(body.error ? { rpc: body.error } : {}) };
    return { ...body.result?.structuredContent, ...meta } as Reply;
  };
  const agent = (path: string, method: string, body?: JsonValue) => send(path, method, body, token);
  const read = async <T>(path: string, method = 'GET') =>
    (await (await send(path, method)).json()) as T;
  const conversationId = () =>
    runtime.store.session(runtime.messages.ports.sessionId).conversationId;
  const view = (id: string) => read<ConversationView>(`v1/conversations/${id}`);
  const snapshot = () => read<Snapshot>('v1/session');
  const other = () => read<ConversationSelection>('v1/conversations', 'POST');
  return { runtime, token, send, agent, tool, read, conversationId, view, snapshot, other };
}

const steps = {
  nodes: { you: 'You', ovh: 'OVH', session: 'Session' },
  steps: [
    { title: 'You ask', flows: ['you>ovh: task'] },
    { title: 'It is taken', flows: ['session>ovh'] },
  ],
};
const diagram = `\`\`\`ovh-steps\n${JSON.stringify(steps)}\n\`\`\``;
const text = `# The way of a task\n\nIt waits.\n\n## Who takes it\n\n${diagram}`;

async function written(options = workspace(gpt)) {
  const s = app(options, { liveSockets: provider().factory });
  const made = await s.tool('artifact_create', {
    conversation_id: s.conversationId(),
    title: 'Way',
    text,
  });
  const id = made['artifact_id'] as string;
  const artifact = () => s.read<Artifact>(`v1/artifacts/${id}`);
  const open = (body: JsonValue) => s.agent(`v1/artifacts/${id}/open`, 'POST', body);
  return { ...s, id, artifact, open, options };
}

test('another agent shows a text at a heading, a passage or a step and changes nothing', async () => {
  const s = await written();
  await s.send(`v1/artifacts/${s.id}`, 'POST', { action: 'close' });

  const at = await s.tool('artifact_open', { artifact_id: s.id, at: 'Who takes it' });
  expect(at).toMatchObject({ artifact_id: s.id, revision: 1, state: 'open', isError: false });
  expect(at['place']).toBeUndefined();
  const first = await s.artifact();
  const { range, time } = first.data.place!;
  expect(text.slice(range!.start, range!.end)).toBe('## Who takes it');
  expect(first).toMatchObject({ state: 'open', data: { revision: 1 } });
  expect((await s.snapshot()).artifact?.data.place).toEqual(first.data.place!);

  // The same passage asked again is a new request.
  await Bun.sleep(2);
  await s.tool('artifact_open', { artifact_id: s.id, at: 'Who takes it' });
  expect((await s.artifact()).data.place!.time! > time!).toBe(true);

  const step = await s.open({ step: 2 });
  expect([step.status, await step.json()]).toEqual([
    200,
    { artifact_id: s.id, revision: 1, state: 'open', step: 2 },
  ]);
  const placed = (await s.artifact()).data.place!;
  expect(placed.step).toBe(2);
  expect(text.slice(placed.range!.start, placed.range!.end)).toBe(diagram);

  // A failed jump still opens the text and keeps where it stood.
  expect(await s.tool('artifact_open', { artifact_id: s.id, at: 'nowhere' })).toMatchObject({
    state: 'open',
    place: 'text_not_found',
  });
  expect(await s.tool('artifact_open', { artifact_id: s.id, step: 3 })).toMatchObject({
    place: 'no_step',
    count: 2,
  });
  expect((await s.artifact()).data.place).toEqual(placed);
  expect((await s.open({ at: 'x', step: 1 })).status).toBe(400);
  expect((await s.open({ step: 0 })).status).toBe(400);
});

test('the step stays over a tap, a change and a restart, and a change drops the passage', async () => {
  const s = await written();
  await s.open({ step: 1 });
  const asked = (await s.artifact()).data.place!;

  // The user's tap moves the step and asks no screen to jump again.
  const tapped = await s.send(`v1/artifacts/${s.id}`, 'POST', { action: 'open', step: 2 });
  expect(tapped.status).toBe(200);
  expect((await s.artifact()).data.place).toEqual({ ...asked, step: 2 });

  await s.tool('artifact_edit', {
    artifact_id: s.id,
    revision: 1,
    edits: [{ old: 'It waits.', new: 'It waits a day.' }],
  });
  expect((await s.artifact()).data).toMatchObject({ revision: 2, place: { step: 2 } });
  expect((await s.artifact()).data.place!.range).toBeUndefined();

  for (const close of cleanup.splice(-1)) close();
  const again = app(s.options, { liveSockets: provider().factory });
  const restored = await again.read<Artifact>(`v1/artifacts/${s.id}`);
  expect(restored.data.place!.step).toBe(2);
});

test('a diagram that cannot be drawn is refused with its step, also in an edit', async () => {
  const s = await written();
  const broken = await s.tool('artifact_edit', {
    artifact_id: s.id,
    revision: 1,
    edits: [{ old: 'session>ovh', new: 'mailbox>ovh' }],
  });
  expect((broken['rpc'] as { message: string }).message).toBe(
    'Step 2: flow "mailbox>ovh" names no node "mailbox". Nothing was changed.',
  );
  expect((await s.artifact()).data.revision).toBe(1);
  const created = await s.tool('artifact_create', {
    conversation_id: s.conversationId(),
    title: 'Broken',
    text: '```ovh-steps\n{}\n```',
  });
  expect(JSON.stringify(created)).toContain('Nothing was changed');
});

test('showing needs a credential, stays in the folder and confirms neither seen nor read', async () => {
  const s = await written();
  const unread = async () =>
    (await s.read<InboxPage>('v1/inbox?kind=artifact&readState=unread')).items.length;
  expect(await unread()).toBe(1);
  expect((await s.open({ at: 'It waits.' })).status).toBe(200);
  expect(await unread()).toBe(1);
  expect((await s.artifact()).data.seenRevision).toBeUndefined();

  expect((await s.send(`v1/artifacts/${s.id}/open`, 'POST', {}, 'x'.repeat(40))).status).toBe(401);
  expect((await s.agent(`v1/artifacts/${s.id}`, 'POST', { action: 'open' })).status).toBe(403);
  const elsewhere = s.runtime.store.create(`${s.options.root}/elsewhere`);
  const foreign = s.runtime.store.artifacts.create(elsewhere.id, {
    id: 'art_00000000000000000000000001' as Artifact['id'],
    title: 'Foreign',
    text: 'Not yours',
    changedBy: { kind: 'user' },
    closed: true,
  });
  for (const unknown of [foreign.id, `art_${'9'.repeat(26)}`]) {
    const answer = await s.agent(`v1/artifacts/${unknown}/open`, 'POST', {});
    expect([answer.status, await answer.json()]).toEqual([404, { error: 'Artifact not found' }]);
    expect(await s.tool('artifact_open', { artifact_id: unknown })).toMatchObject({
      isError: true,
      code: 'not_found',
    });
  }
  expect(s.runtime.store.artifacts.get(elsewhere.id, foreign.id)!.state).toBe('closed');
});
