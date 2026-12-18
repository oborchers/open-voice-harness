import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import type { ConversationSelection, SessionId } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { answer, taskServer, type ServerOptions } from './mcp-task-peer';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';
import { client, geminiPeer, provider } from './live-tool-helper';
import { virtualTime } from '../unit/time';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const profile = `[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
transport="websocket"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`;
const ask = {
  name: 'sessions__ask_session',
  arguments: JSON.stringify({ name: 'research', text: 'Which build?' }),
};
const echo = (text: string) => ({ name: 'remote__echo', arguments: JSON.stringify({ text }) });
const late = 'late answer';

type Peer = { requests: { [key: string]: unknown }[] };
type Runtime = ReturnType<typeof start>;

function launcher(options: ReturnType<typeof workspace>) {
  const time = virtualTime();
  const launch = () => {
    const peer = provider();
    const runtime = start(options, { liveSockets: peer.factory, liveScheduler: time.scheduler });
    let open = true;
    cleanup.push(() => open && runtime.close());
    return {
      peer,
      runtime,
      close() {
        open = false;
        runtime.close();
      },
    };
  };
  return { time, launch };
}

/** A Tasks peer: the request carries a retry key and the result arrives by polling. */
function taskApp(serverOptions?: ServerOptions) {
  const options = workspace(profile);
  const server = taskServer(serverOptions);
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.sessions]\ntransport="http"\ntranscript_proof=true\nidempotency_keys={ask_session="request_id"}\nurl="${server.url}mcp"\n`,
  );
  const { time, launch } = launcher(options);
  return { options, server, time, launch, ...launch() };
}

/** A plain MCP peer without Tasks. Its reply is held until the test releases it. */
function plainApp() {
  const options = workspace(profile);
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const remote = httpPeer({ callGate: release.promise, onCall: () => entered.resolve() });
  cleanup.push(() => release.resolve());
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"`,
  );
  const { time, launch } = launcher(options);
  return {
    options,
    remote,
    time,
    launch,
    release: release.resolve,
    entered: entered.promise,
    ...launch(),
  };
}

function when(runtime: Runtime, condition: () => boolean) {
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
/** Runs the work once, synchronously inside the store publication that first meets the condition. */
function onceWhen(
  runtime: Runtime,
  condition: (event: { type: string; data?: unknown }) => boolean,
  work: () => void,
) {
  let fired = false;
  cleanup.push(
    runtime.store.subscribe((event) => {
      if (fired || !condition(event)) return;
      fired = true;
      work();
    }),
  );
}
const switchProvider = (runtime: Runtime, id: SessionId) =>
  runtime.store.connect(id, 'provider', 'audio');
const toolCalls = (server: { requests: { method: string }[] }) =>
  server.requests.filter(({ method }) => method === 'tools/call');
const replies = (runtime: Runtime, id: SessionId) =>
  runtime.store.messages(id).filter(({ data }) => (data as { text?: string }).text === answer);
const taskReplies = (runtime: Runtime, id: SessionId) =>
  runtime.store.conversations
    .history(id)
    .filter(({ toolEvent }) => toolEvent?.kind === 'task_reply');
const lateMessages = (runtime: Runtime, id: SessionId) =>
  runtime.store.messages(id).filter((message) => JSON.stringify(message.data).includes(late));
const outputs = (peer: Peer, callId: string) =>
  peer.requests.filter(
    (request) =>
      request['type'] === 'response.item.create' &&
      (request['item'] as { call_id?: string }).call_id === callId,
  );
const starts = (peer: Peer) => peer.requests.filter(({ type }) => type === 'session.start').length;
const callState = (runtime: Runtime, id: SessionId) => runtime.store.calls(id).at(-1)?.state;
const remoteTask = (runtime: Runtime, id: SessionId) =>
  runtime.store.remoteMcp.pending(id)[0]?.data.remoteTask;
const observations = (runtime: Runtime) =>
  runtime.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .map(({ data }) => data as { reason?: string; delivery?: string });

async function reconnect(app: {
  peer: { disconnect(): void } & Peer;
  time: ReturnType<typeof virtualTime>;
}) {
  app.peer.disconnect();
  app.time.advance(5000);
  await Bun.sleep(0);
  expect(starts(app.peer)).toBe(2);
}
async function otherConversation(runtime: Runtime, key: string): Promise<SessionId> {
  const response = await fetch(runtime.url + 'v1/conversations', {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as ConversationSelection).conversation.sessionId;
}

test('a provider loss after the request left keeps the Task and answers once in the original conversation', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('lost', 'mcp_call', ask);
  await held.called;
  await reconnect(app);
  held.release();
  await when(app.runtime, () => remoteTask(app.runtime, id)?.state === 'working');
  const done = when(app.runtime, () => replies(app.runtime, id).length === 1);
  app.server.set('completed');
  await done;
  expect(toolCalls(app.server)).toHaveLength(1);
  expect(app.server.calls).toHaveLength(1);
  expect(taskReplies(app.runtime, id)).toHaveLength(1);
  expect(outputs(app.peer, 'lost')).toHaveLength(0);
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
});

test('a final provider loss after the request left keeps the Task', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  const voice = await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('ended', 'mcp_call', ask);
  await held.called;
  app.peer.receive({ type: 'session.closed', reason: 'remote_hangup' });
  await voice.closed;
  held.release();
  await when(app.runtime, () => remoteTask(app.runtime, id)?.state === 'working');
  await when(app.runtime, () => callState(app.runtime, id) === 'succeeded');
  const done = when(app.runtime, () => replies(app.runtime, id).length === 1);
  app.server.set('completed');
  await done;
  expect(toolCalls(app.server)).toHaveLength(1);
  expect(app.server.effects()).toBe(1);
  expect(taskReplies(app.runtime, id)).toHaveLength(1);
});

test('hanging up with the request in flight keeps the Task and answers once in the original conversation', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  const voice = await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('hangup', 'mcp_call', ask);
  await held.called;
  voice.ws.send(JSON.stringify({ type: 'finish' }));
  await voice.closed;
  held.release();
  await when(app.runtime, () => remoteTask(app.runtime, id)?.state === 'working');
  await when(app.runtime, () => callState(app.runtime, id) === 'succeeded');
  const done = when(app.runtime, () => replies(app.runtime, id).length === 1);
  app.server.set('completed');
  await done;
  expect(toolCalls(app.server)).toHaveLength(1);
  expect(app.server.effects()).toBe(1);
  expect(taskReplies(app.runtime, id)).toHaveLength(1);
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
});

test('switching to another conversation with the request in flight answers in the original one only', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('switch', 'mcp_call', ask);
  await held.called;
  const next = await otherConversation(app.runtime, 'switch-away');
  expect(next).not.toBe(id);
  held.release();
  await when(app.runtime, () => remoteTask(app.runtime, id)?.state === 'working');
  const done = when(app.runtime, () => replies(app.runtime, id).length === 1);
  app.server.set('completed');
  await done;
  expect(toolCalls(app.server)).toHaveLength(1);
  expect(app.server.effects()).toBe(1);
  expect(taskReplies(app.runtime, id)).toHaveLength(1);
  expect(app.runtime.store.messages(next)).toHaveLength(0);
  expect(taskReplies(app.runtime, next)).toHaveLength(0);
});

test('a switch while the journal entry is prepared cancels the call before anything is sent', async () => {
  const app = taskApp();
  await app.runtime.mcp.discover('sessions');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  onceWhen(
    app.runtime,
    () => app.runtime.store.remoteMcp.pending(id).length === 1,
    () => switchProvider(app.runtime, id),
  );
  app.peer.call('prepared', 'mcp_call', ask);
  await when(app.runtime, () =>
    ['cancelled', 'unknown'].includes(callState(app.runtime, id) ?? ''),
  );
  await Bun.sleep(50);
  expect(callState(app.runtime, id)).toBe('cancelled');
  expect(toolCalls(app.server)).toHaveLength(0);
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
  expect(observations(app.runtime).some(({ delivery }) => delivery === 'not_sent')).toBe(true);
  expect(observations(app.runtime).some(({ reason }) => reason === 'dispatch_started')).toBe(false);
});

test('a switch while the dispatch is announced comes after the SDK call and keeps the request', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  onceWhen(
    app.runtime,
    ({ type, data }) =>
      type === 'mcp.observation' && (data as { reason?: string }).reason === 'dispatch_started',
    () => switchProvider(app.runtime, id),
  );
  app.peer.call('announced', 'mcp_call', ask);
  await held.called;
  held.release();
  await when(app.runtime, () => remoteTask(app.runtime, id)?.state === 'working');
  const done = when(app.runtime, () => replies(app.runtime, id).length === 1);
  app.server.set('completed');
  await done;
  expect(toolCalls(app.server)).toHaveLength(1);
  expect(app.server.effects()).toBe(1);
  expect(taskReplies(app.runtime, id)).toHaveLength(1);
});

test('a barge-in cancellation after the request left keeps the Task', async () => {
  const options = workspace('');
  put(
    join(options.home, 'config.toml'),
    await Bun.file('examples/gemini-live/profile.toml').text(),
  );
  const server = taskServer();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.sessions]\ntransport="http"\ntranscript_proof=true\nidempotency_keys={ask_session="request_id"}\nurl="${server.url}mcp"\n`,
  );
  const peer = geminiPeer();
  const time = virtualTime();
  const runtime = start(options, { liveSockets: peer.factory, liveScheduler: time.scheduler });
  cleanup.push(() => runtime.close());
  const held = server.hold();
  await runtime.mcp.discover('sessions');
  await client(runtime.url, cleanup);
  const id = runtime.messages.ports.sessionId;
  peer.call({ id: 'barge', name: 'mcp_call', args: ask });
  await held.called;
  peer.emit({ toolCallCancellation: { ids: ['barge'] } });
  held.release();
  await when(runtime, () => remoteTask(runtime, id)?.state === 'working');
  const done = when(runtime, () => replies(runtime, id).length === 1);
  server.set('completed');
  await done;
  expect(toolCalls(server)).toHaveLength(1);
  expect(taskReplies(runtime, id)).toHaveLength(1);
});

test('a provider loss after the request left delivers a plain MCP result once to the original conversation', async () => {
  const app = plainApp();
  await app.runtime.mcp.discover('remote');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('plain', 'mcp_call', echo(late));
  await app.entered;
  await reconnect(app);
  const done = when(app.runtime, () => lateMessages(app.runtime, id).length === 1);
  app.release();
  await done;
  await Bun.sleep(50);
  expect(lateMessages(app.runtime, id)).toHaveLength(1);
  expect(callState(app.runtime, id)).toBe('succeeded');
  expect(app.remote.counts.call).toBe(1);
  expect(outputs(app.peer, 'plain')).toHaveLength(0);
});

test('hanging up with a plain MCP request in flight delivers its result once', async () => {
  const app = plainApp();
  await app.runtime.mcp.discover('remote');
  const voice = await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('plain-hangup', 'mcp_call', echo(late));
  await app.entered;
  voice.ws.send(JSON.stringify({ type: 'finish' }));
  await voice.closed;
  const done = when(app.runtime, () => lateMessages(app.runtime, id).length === 1);
  app.release();
  await done;
  await Bun.sleep(50);
  expect(lateMessages(app.runtime, id)).toHaveLength(1);
  expect(callState(app.runtime, id)).toBe('succeeded');
  expect(app.remote.counts.call).toBe(1);
});

test('a switch between the journal result and its delivery announces the result once in the original conversation', async () => {
  const app = plainApp();
  await app.runtime.mcp.discover('remote');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  onceWhen(
    app.runtime,
    () => callState(app.runtime, id) === 'succeeded',
    () => switchProvider(app.runtime, id),
  );
  app.peer.call('gap', 'mcp_call', echo(late));
  await app.entered;
  const done = when(app.runtime, () => lateMessages(app.runtime, id).length === 1);
  app.release();
  await done;
  await Bun.sleep(50);
  expect(lateMessages(app.runtime, id)).toHaveLength(1);
  expect(outputs(app.peer, 'gap')).toHaveLength(0);
  expect(app.remote.counts.call).toBe(1);
});

test('a start with another conversation selected marks the unfinished voice call of the old one unknown', async () => {
  const app = plainApp();
  await app.runtime.mcp.discover('remote');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('orphan', 'mcp_call', echo(late));
  await app.entered;
  const next = await otherConversation(app.runtime, 'orphan-switch');
  app.release();
  app.runtime.close();
  {
    // The process died before the journal could close the call.
    using db = new Database(join(app.options.home, 'state/runtime.sqlite'));
    db.run(
      `UPDATE records SET value=json_set(value,'$.state','running') WHERE session_id='${id}' AND id LIKE 'call_%'`,
    );
  }
  const restarted = app.launch().runtime;
  expect(restarted.messages.ports.sessionId).toBe(next);
  expect(restarted.store.calls(id).map(({ state }) => state)).toEqual(['unknown']);
});

test('an orderly shutdown after the hand-over keeps the recovery entry and repeats with the same key', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('shutdown', 'mcp_call', ask);
  await held.called;
  app.close();
  held.release();
  const { runtime } = app.launch();
  await when(runtime, () => remoteTask(runtime, id)?.state === 'working');
  const done = when(runtime, () => replies(runtime, id).length === 1);
  app.server.set('completed');
  await done;
  expect(app.server.effects()).toBe(1);
  expect(toolCalls(app.server)).toHaveLength(2);
  const keys = app.server.calls.map((args) => (args as { request_id: string }).request_id);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[0]).toBe(runtime.store.calls(id)[0]!.id);
  expect(replies(runtime, id)).toHaveLength(1);
});

test('an explicit cancellation still ends a Task that outlived the hangup', async () => {
  const app = taskApp();
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  const voice = await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('cancel', 'mcp_call', ask);
  await held.called;
  voice.ws.send(JSON.stringify({ type: 'finish' }));
  await voice.closed;
  held.release();
  await when(app.runtime, () => remoteTask(app.runtime, id)?.state === 'working');
  const callId = app.runtime.store.remoteMcp.pending(id)[0]!.id;
  const cancelled = await app.runtime.tools.invoke('mcp_task_cancel', { call_id: callId });
  expect(JSON.parse(cancelled.text)).toMatchObject({
    status: 'cancelled',
    result: { status: 'cancelled' },
  });
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
  expect(replies(app.runtime, id)).toHaveLength(0);
});

test('an abort before the connection is up cancels the call as not sent', async () => {
  const app = plainApp();
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  onceWhen(
    app.runtime,
    () => callState(app.runtime, id) === 'running',
    () => switchProvider(app.runtime, id),
  );
  app.peer.call('early', 'mcp_call', echo(late));
  await when(app.runtime, () =>
    ['cancelled', 'unknown'].includes(callState(app.runtime, id) ?? ''),
  );
  await Bun.sleep(50);
  expect(callState(app.runtime, id)).toBe('cancelled');
  expect(app.remote.counts.call).toBe(0);
  const stored = app.runtime.store.calls(id)[0]!.data as { result: { text: string } };
  expect(JSON.parse(stored.result.text)).toMatchObject({
    status: 'cancelled',
    delivery: 'not_sent',
  });
});

test('a withdrawn call announces its result when the model cannot take it any more', async () => {
  const options = workspace('');
  put(
    join(options.home, 'config.toml'),
    await Bun.file('examples/gemini-live/profile.toml').text(),
  );
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const remote = httpPeer({ callGate: release.promise, onCall: () => entered.resolve() });
  cleanup.push(() => release.resolve());
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"`,
  );
  const peer = geminiPeer();
  const runtime = start(options, {
    liveSockets: peer.factory,
    liveScheduler: virtualTime().scheduler,
  });
  cleanup.push(() => runtime.close());
  await runtime.mcp.discover('remote');
  await client(runtime.url, cleanup);
  const id = runtime.messages.ports.sessionId;
  // The model withdraws the call while the journal stores the result.
  onceWhen(
    runtime,
    () => callState(runtime, id) === 'succeeded',
    () => peer.emit({ toolCallCancellation: { ids: ['withdrawn'] } }),
  );
  peer.call({ id: 'withdrawn', name: 'mcp_call', args: echo(late) });
  await entered.promise;
  const done = when(runtime, () => lateMessages(runtime, id).length === 1);
  release.resolve();
  await done;
  await Bun.sleep(50);
  const answers = peer.frames.flatMap(({ toolResponse }) => toolResponse?.functionResponses ?? []);
  expect(answers.filter(({ id: callId }) => callId === 'withdrawn')).toHaveLength(0);
  expect(lateMessages(runtime, id)).toHaveLength(1);
  expect(remote.counts.call).toBe(1);
});

test('a directly projected MCP tool also outlives the provider', async () => {
  const app = plainApp();
  await app.runtime.mcp.discover('remote');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('direct', 'remote__echo', { text: late });
  await app.entered;
  await reconnect(app);
  const done = when(app.runtime, () => lateMessages(app.runtime, id).length === 1);
  app.release();
  await done;
  expect(app.remote.counts.call).toBe(1);
  expect(callState(app.runtime, id)).toBe('succeeded');
  expect(outputs(app.peer, 'direct')).toHaveLength(0);
});

test('an orderly shutdown after the hand-over recovers a directly completed answer once', async () => {
  const app = taskApp({ immediate: true });
  const held = app.server.hold();
  await app.runtime.mcp.discover('sessions');
  await client(app.runtime.url, cleanup);
  const id = app.runtime.messages.ports.sessionId;
  app.peer.call('direct-complete', 'mcp_call', ask);
  await held.called;
  app.close();
  held.release();
  const { runtime } = app.launch();
  await when(runtime, () => replies(runtime, id).length === 1);
  expect(app.server.effects()).toBe(1);
  expect(runtime.store.remoteMcp.pending(id)).toHaveLength(0);
  expect(replies(runtime, id)).toHaveLength(1);
});
