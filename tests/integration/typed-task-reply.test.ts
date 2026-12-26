import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type {
  ConversationSelection,
  InboxPage,
  ModelTurn,
  SessionId,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { answer, taskId, taskServer } from './mcp-task-peer';
import { cleanup, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const askInput = { name: 'research', text: 'Which build?' };

/** A text model that sends one session request and then answers in text. */
function setup() {
  const options = workspace(`[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
`);
  const server = taskServer();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
idempotency_keys={ask_session="request_id"}
url="${server.url}mcp"
`,
  );
  const turns: ModelTurn[] = [];
  const launch = () => {
    const peer = provider();
    const runtime = start(options, {
      liveSockets: peer.factory,
      textModel: {
        turn: (turn) => {
          turns.push(turn);
          return Promise.resolve(
            turns.length === 1
              ? {
                  text: '',
                  toolCalls: [
                    {
                      id: 'ask',
                      name: 'mcp_call',
                      input: { name: 'sessions__ask_session', arguments: JSON.stringify(askInput) },
                    },
                  ],
                  finish: 'tools' as const,
                }
              : { text: 'Noted.', toolCalls: [], finish: 'stop' as const },
          );
        },
      },
    });
    let open = true;
    const close = () => {
      if (open) runtime.close();
      open = false;
    };
    cleanup.push(close);
    return { peer, runtime, close };
  };
  return { ...launch(), launch, server, turns };
}

type Runtime = ReturnType<typeof start>;

function request(runtime: Runtime, path: string, method: string, body?: object) {
  return fetch(runtime.url + 'v1/conversations' + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

function until(runtime: Runtime, condition: () => boolean) {
  if (condition()) return Promise.resolve();
  const deferred = Promise.withResolvers<void>();
  const off = runtime.store.subscribe(() => {
    if (!condition()) return;
    off();
    deferred.resolve();
  });
  cleanup.push(off);
  return deferred.promise;
}

async function type(runtime: Runtime, id: SessionId, text: string) {
  const response = await request(runtime, `/${conversationId(id)}/messages`, 'POST', { text });
  expect(response.status).toBe(200);
  const message = (await response.json()) as TypedMessage;
  await until(runtime, () => runtime.store.typed.get(message.id)?.state === 'completed');
}

const replies = (runtime: Runtime, id: SessionId) =>
  runtime.store.conversations
    .history(id)
    .filter(({ toolEvent }) => toolEvent?.kind === 'task_reply');

async function markUnread(runtime: Runtime) {
  const list = await fetch(runtime.url + 'v1/inbox?kind=result&readState=read');
  const [item] = ((await list.json()) as InboxPage).items;
  const { id, readRevision } = item!;
  const response = await fetch(runtime.url + `v1/inbox/${id}/read-state`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ readState: 'unread', readRevision }),
  });
  expect(response.status).toBe(200);
}

async function sendTyped() {
  const app = setup();
  await app.runtime.mcp.load('sessions');
  const id = app.runtime.messages.ports.sessionId;
  await type(app.runtime, id, 'Ask research which build to use.');
  return { app, id };
}

for (const change of ['none', 'restart', 'archive'] as const) {
  test(`a typed request gets its session reply in the original conversation, ${change} while waiting`, async () => {
    const { app, id } = await sendTyped();
    expect(app.runtime.store.remoteMcp.pending(id)[0]?.data.remoteTask).toMatchObject({
      state: 'working',
      taskId,
    });
    const response = await request(app.runtime, '', 'POST');
    const other = ((await response.json()) as ConversationSelection).conversation.sessionId;
    if (change === 'archive') {
      const archived = await request(app.runtime, `/${conversationId(id)}/organization`, 'PATCH', {
        archived: true,
      });
      expect(archived.status).toBe(200);
    }
    if (change === 'restart') app.close();
    const { runtime, peer } = change === 'restart' ? app.launch() : app;
    app.server.set('completed');
    await until(runtime, () => replies(runtime, id).length === 1);

    expect(replies(runtime, id)).toMatchObject([
      { text: answer, toolEvent: { source: 'sessions', state: 'completed' } },
    ]);
    expect(replies(runtime, other)).toHaveLength(0);
    expect(runtime.store.remoteMcp.pending(id)).toHaveLength(0);
    expect(app.server.calls).toHaveLength(1);
    // Delivery alone starts no model turn, no call and no announcement.
    expect(app.turns).toHaveLength(2);
    expect(peer.requests).toHaveLength(0);
    expect(runtime.store.deliveryAttempts(id, runtime.store.messages(id)[0]!.id)).toHaveLength(0);

    const unread = async () => {
      const response = await fetch(runtime.url + 'v1/inbox?kind=result&readState=unread');
      return ((await response.json()) as { items: unknown[] }).items.length;
    };
    expect(await unread()).toBe(1);

    await type(runtime, id, 'What did they say?');
    const [reply] = replies(runtime, id);
    const context = app.turns[2]?.summary?.text ?? '';
    expect(context).toContain(answer);
    expect(context).toContain(`"callId":"${reply!.toolEvent!.callId}"`);
    expect(context).toContain('ask_session');
    // The text model accepted the reply, so the inbox counts it as read.
    expect(await unread()).toBe(0);
    await markUnread(runtime);
    await type(runtime, id, 'And once more?');
    expect(await unread()).toBe(1);
  });
}

test('deleting the conversation of a typed request drops its reply like a call', async () => {
  const { app, id } = await sendTyped();
  await request(app.runtime, '', 'POST');
  const path = `/${conversationId(id)}`;
  expect((await request(app.runtime, path, 'DELETE')).status).toBe(200);
  // A short poll interval can ask once before the deletion.
  const before = app.server.requests.length;
  app.server.set('completed');
  app.close();
  const { runtime } = app.launch();
  expect((await request(runtime, path, 'GET')).status).toBe(404);
  const later = app.server.requests.slice(before);
  expect(later.filter(({ method }) => method.startsWith('tasks/'))).toEqual([]);
});

test('cancelling a typed request after it left still collects the reply', async () => {
  const app = setup();
  await app.runtime.mcp.load('sessions');
  const id = app.runtime.messages.ports.sessionId;
  const held = app.server.hold();
  const sent = await request(app.runtime, `/${conversationId(id)}/messages`, 'POST', {
    text: 'Ask research which build to use.',
  });
  const message = (await sent.json()) as TypedMessage;
  await held.called;
  const cancelled = await request(
    app.runtime,
    `/${conversationId(id)}/messages/${message.id}/cancel`,
    'POST',
  );
  expect(cancelled.status).toBe(200);
  app.server.set('completed');
  held.release();
  await until(app.runtime, () => replies(app.runtime, id).length === 1);
  expect(app.server.calls[1]).toEqual(app.server.calls[0]);
  // The abort left the call unknown until the server answered the repeat.
  const callId = replies(app.runtime, id)[0]!.toolEvent!.callId!;
  expect(app.runtime.store.remoteMcp.read(id, callId)?.state).toBe('succeeded');
}, 15000);

test('the next call of the conversation knows the reply to a typed request', async () => {
  const { app, id } = await sendTyped();
  app.server.set('completed');
  await until(app.runtime, () => replies(app.runtime, id).length === 1);
  await client(app.runtime.url, cleanup);
  await Bun.sleep(200);
  expect(JSON.stringify(app.peer.requests)).toContain(answer);
});
