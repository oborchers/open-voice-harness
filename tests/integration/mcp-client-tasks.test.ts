import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import { conversationId } from '@ovh/core';
import type {
  ConversationAttachment,
  ConversationSelection,
  ConversationView,
  JsonValue,
  McpSettings,
  SessionId,
  TranscriptEntry,
  TypedMessage,
} from '@ovh/core/contracts';
import { threadItems } from '../../apps/web/state/thread';
import { startTestRuntime as start } from '../fixtures/runtime';
import { acknowledgement, answer, taskId, taskServer, type ServerOptions } from './mcp-task-peer';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { client, geminiPeer, provider } from './live-tool-helper';
import { spansOf, type ExportBody } from './telemetry-helper';
import { virtualTime } from '../unit/time';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const askInput = { name: 'research', text: 'Which build?' };

const hour = 60 * 60 * 1000;

function setup(
  serverOptions?: ServerOptions,
  connection: 'http' | 'stdio' | 'managed' = 'http',
  remoteTime?: ReturnType<typeof virtualTime>,
  serverConfig = '',
  ownerConfig = '',
) {
  const options = workspace(`[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
${ownerConfig}`);
  const server = taskServer({
    ...serverOptions,
    ...(remoteTime ? { now: remoteTime.clock.now } : {}),
  });
  if (connection === 'stdio')
    put(
      join(options.home, 'mcp.toml'),
      `config_version=1
[servers.sessions]
transport="stdio"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/mcp/tasks-stdio.mjs')])}
${serverConfig}`,
    );
  else if (connection === 'http') configure(options.home, server.url, serverConfig);
  const launch = () => {
    const peer = provider();
    const runtime = start(options, {
      liveSockets: peer.factory,
      textModel: {
        turn: () =>
          Promise.resolve({ text: 'I received the image.', toolCalls: [], finish: 'stop' }),
      },
      ...(remoteTime ? { remoteTaskTiming: remoteTime } : {}),
    });
    let open = true;
    const close = () => {
      if (open) runtime.close();
      open = false;
    };
    cleanup.push(close);
    return { peer, runtime, close };
  };
  return { ...launch(), launch, server, options };
}

function configure(home: string, url: URL, serverConfig = '') {
  put(
    join(home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
${serverConfig}
${serverConfig.includes('idempotency_keys') ? '' : 'idempotency_keys={ask_session="request_id"}'}
url="${url}mcp"
`,
  );
}

type App = ReturnType<typeof setup>;
async function ask({ peer, runtime }: App) {
  await runtime.mcp.load('sessions');
  const connection = await client(runtime.url, cleanup);
  return { connection, receipt: await question(peer, 'question') };
}

async function question(peer: App['peer'], id: string, tool = 'ask_session') {
  const confirmation = peer.result(id);
  peer.call(id, 'mcp_call', {
    name: `sessions__${tool}`,
    arguments: JSON.stringify(askInput),
  });
  const { item } = await confirmation;
  const { external } = JSON.parse(item.output) as { external: { text: string } };
  return outcome(external);
}

function notices(runtime: App['runtime'], id: SessionId) {
  return runtime.store
    .messages(id)
    .map(({ id: messageId, data }) => ({
      id: messageId,
      data: data as { originId?: string; text: string },
    }))
    .filter(({ data }) => data.originId?.startsWith('call_'));
}
function delivered(runtime: App['runtime'], id: SessionId) {
  const deferred = Promise.withResolvers<void>();
  const off = runtime.store.subscribe(() => {
    if (!notices(runtime, id).length) return;
    off();
    deferred.resolve();
  });
  cleanup.push(off);
  return deferred.promise;
}

test('a receipt with _meta.announcement is confirmed and one with _meta.ansage is not', async () => {
  for (const [acknowledgementKey, expected] of [
    ['announcement', true],
    ['ansage', false],
  ] as const) {
    const app = setup({ acknowledgementKey });
    const { receipt } = await ask(app);
    expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId } });
    const { result } = receipt as { result: { acknowledgement?: string } };
    expect(result.acknowledgement).toBe(expected ? acknowledgement : undefined);
  }
});

for (const restart of [false, true]) {
  test(`MCP task replies exactly once in the original conversation after ${restart ? 'restart' : 'hangup'}`, async () => {
    const app = setup();
    const original = app.runtime.messages.ports.sessionId;
    const {
      connection: { ws, closed },
      receipt,
    } = await ask(app);
    expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId, acknowledgement } });
    expect(
      app.runtime.store.conversations
        .history(original)
        .find(({ toolEvent }) => toolEvent?.kind === 'tool_result')?.toolEvent,
    ).toMatchObject({ callId: receiptId(receipt), state: 'waiting_reply' });
    expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(0);
    expect(
      outcome(await app.runtime.tools.invoke('status', statusArgs(null))).result,
    ).toMatchObject({
      mcp: {
        tasks: [{ server: 'sessions', taskId, state: 'working', input: askInput }],
        nextOffset: null,
      },
    });
    ws.send(JSON.stringify({ type: 'finish' }));
    await closed;
    const response = await fetch(app.runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'other-conversation' },
    });
    expect(response.status).toBe(200);
    const other = ((await response.json()) as ConversationSelection).conversation.sessionId;
    if (restart) app.close();
    const { runtime } = restart ? app.launch() : app;
    const done = delivered(runtime, original);
    app.server.set('completed');
    await done;
    expect(notices(runtime, original)).toHaveLength(1);
    const [notice] = notices(runtime, original);
    expect(notice?.data).toMatchObject({
      sender: 'sessions',
      originId: receiptId(receipt),
      text: answer,
    });
    const entries = runtime.store
      .events(0)
      .filter(({ type }) => type === 'conversation.transcript')
      .map(({ data }) => data as unknown as TranscriptEntry);
    const entry = entries.find(({ messageId }) => messageId === notice?.id)!;
    const items = threadItems(entries, {}, entry.conversationId).filter(
      ({ toolEvent }) => toolEvent,
    );
    expect(items).toMatchObject([
      {
        id: receiptId(receipt),
        text: '',
        toolEvent: { kind: 'tool_result', state: 'completed' },
      },
      {
        id: String(entry.sequence),
        replyTo: receiptId(receipt),
        time: entry.time,
        text: answer,
        toolEvent: {
          kind: 'task_reply',
          source: 'sessions',
          tool: 'ask_session',
          state: 'completed',
        },
      },
    ]);
    expect(notices(runtime, other)).toHaveLength(0);
    expect(runtime.store.remoteMcp.pending(original)).toHaveLength(0);
    expect(app.server.calls).toHaveLength(1);
    expect(app.server.calls[0]).toMatchObject(askInput);
    expect((app.server.calls[0] as { request_id: string }).request_id).toMatch(/^call_/);
  });
}

function conversationRequest(runtime: App['runtime'], suffix = '', method = 'GET', body?: object) {
  return fetch(runtime.url + 'v1/conversations' + suffix, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function viewConversation(runtime: App['runtime'], id: SessionId) {
  const response = await conversationRequest(runtime, '/' + conversationId(id));
  expect(response.status).toBe(200);
  return (await response.json()) as ConversationView;
}

const conversationKey = 'io.github.oborchers.open-voice-harness/conversationId';

test.each([
  { retention: 'without a server retention time' },
  { retention: 'with a four-day server retention time', ttlMs: 96 * hour },
])('recovers a 72-hour result in its original conversation $retention', async ({ ttlMs }) => {
  const time = virtualTime();
  const app = setup(ttlMs === undefined ? {} : { ttlMs }, 'http', time, 'diagnostic_context=true');
  const original = app.runtime.messages.ports.sessionId;
  const {
    connection: { ws, closed },
    receipt,
  } = await ask(app);
  expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId, acknowledgement } });
  const callId = receiptId(receipt);
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  const created = await conversationRequest(app.runtime, '', 'POST');
  expect(created.status).toBe(200);
  const other = ((await created.json()) as ConversationSelection).conversation.sessionId;
  for (const id of [original, other]) {
    const renamed = await conversationRequest(app.runtime, '/' + conversationId(id), 'PATCH', {
      title: 'Build status',
    });
    expect(renamed.status).toBe(200);
  }
  app.close();
  time.advance(72 * hour);
  app.server.set('completed');
  const monday = app.launch();
  expect(monday.runtime.messages.ports.sessionId).toBe(other);
  const otherCall = await client(monday.runtime.url, cleanup);
  const done = delivered(monday.runtime, original);
  // Due checks leave spread over the first seconds after a start.
  time.advance(10000);
  await done;
  expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(1);
  // The other conversation is selected. The call and its status check still name the first one.
  const methods = new Set(app.server.metas.map(({ method }) => method));
  expect(methods).toEqual(new Set(['tools/call', 'tasks/get']));
  for (const { meta } of app.server.metas) {
    expect(meta[conversationKey]).toBe(conversationId(original));
    expect(meta[conversationKey]).not.toBe(conversationId(other));
  }
  expect(notices(monday.runtime, original).map(({ data }) => data.text)).toEqual([answer]);
  expect(notices(monday.runtime, other)).toHaveLength(0);
  const providerFrames = JSON.stringify(monday.peer.requests);
  expect(providerFrames).not.toContain(answer);
  expect(providerFrames).not.toContain(callId);
  const otherView = await viewConversation(monday.runtime, other);
  expect(otherView.entries.some(({ toolEvent, text }) => toolEvent || text.includes(answer))).toBe(
    false,
  );
  const originalView = await viewConversation(monday.runtime, original);
  expect(originalView.conversation.title).toBe(otherView.conversation.title);
  expect(
    threadItems(originalView.entries, {}, conversationId(original)).filter(
      ({ toolEvent }) => toolEvent,
    ),
  ).toMatchObject([
    { id: callId, toolEvent: { kind: 'tool_result', state: 'completed' } },
    { replyTo: callId, text: answer, toolEvent: { kind: 'task_reply', state: 'completed' } },
  ]);
  otherCall.ws.send(JSON.stringify({ type: 'finish' }));
  await otherCall.closed;
  monday.close();

  const { runtime, peer } = app.launch();
  time.advance(24 * hour);
  expect((await viewConversation(runtime, original)).entries).toEqual(originalView.entries);
  expect(
    (await conversationRequest(runtime, '/' + conversationId(original) + '/resume', 'POST')).status,
  ).toBe(200);
  const returned = await client(runtime.url, cleanup);
  await Bun.sleep(800);
  expect(JSON.stringify(peer.requests)).not.toContain(answer);
  const summary = peer.result('return-results');
  peer.call('return-results', 'conversation_updates', { view: 'results', id: null, offset: 0 });
  const { external } = JSON.parse((await summary).item.output) as { external: { text: string } };
  expect(outcome(external)).toMatchObject({
    status: 'succeeded',
    result: {
      items: [{ callId, source: 'sessions', title: 'ask_session', state: 'completed' }],
      nextOffset: null,
    },
  });
  returned.ws.send(JSON.stringify({ type: 'finish' }));
  await returned.closed;
  const lookup = outcome(await runtime.tools.invoke('status', statusArgs(callId))).result as {
    task: { state: string };
    result: { output: string; nextOffset: number | null };
  };
  expect(lookup.task.state).toBe('completed');
  expect(lookup.result.nextOffset).toBeNull();
  expect(JSON.parse(lookup.result.output)).toMatchObject({ content: [{ text: answer }] });
  expect(notices(runtime, original)).toHaveLength(1);
  expect(notices(runtime, other)).toHaveLength(0);
  expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(1);
  expect(app.server.calls).toHaveLength(1);
});

test.each([
  { retention: 'past the retention time', ttlMs: 0 },
  { retention: 'within the longer retention time', ttlMs: 96 * hour },
])('a running server recovers after an outage with sparse polls $retention', async ({ ttlMs }) => {
  const time = virtualTime();
  const app = setup({ ttlMs }, 'http', time);
  const {
    connection: { ws, closed },
    receipt,
  } = await ask(app);
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  const { runtime } = app;
  const id = runtime.messages.ports.sessionId;
  const callId = receiptId(receipt);
  const task = () => runtime.store.remoteMcp.read(id, callId)?.data.remoteTask;
  const pollCount = () => app.server.requests.filter(({ method }) => method === 'tasks/get').length;
  app.server.set('lost');
  time.advance(24 * hour - 5000);
  await waitFor(runtime, () => task()?.retries === 1);
  // A task without a change for a day is asked every five minutes.
  time.advance(5 * 60 * 1000);
  // A repeated failure is no event, so the record is read until it shows the second one.
  while (task()?.retries !== 2 && task()?.state !== 'expired') await Bun.sleep(5);
  expect(task()?.state).toBe('working');
  expect(pollCount()).toBe(2);
  expect(notices(runtime, id)).toHaveLength(0);
  const interval = 15 * 60 * 1000;
  time.advance(interval - 1);
  expect(pollCount()).toBe(2);
  app.server.set('working');
  time.advance(1);
  await waitFor(runtime, () => task()?.retries === undefined);
  expect(task()?.state).toBe('working');
  expect(pollCount()).toBe(3);
  time.advance(interval - 1);
  expect(pollCount()).toBe(3);
  app.server.set('completed');
  time.advance(1);
  await waitFor(runtime, () => task()?.state === 'completed');
  expect(pollCount()).toBe(4);
  expect(app.server.calls).toHaveLength(1);
  expect(notices(runtime, id).map(({ data }) => data.text)).toEqual([answer]);
});

test.each([
  {
    name: 'text blocks in order',
    content: [
      { type: 'text', text: 'First line.' },
      { type: 'text', text: 'Second line.' },
    ],
    text: 'First line.\n\nSecond line.',
  },
  {
    name: 'structured content when there is no text',
    content: [{ type: 'resource_link', uri: 'file:///report', name: 'Report' }],
    text: JSON.stringify({
      id: taskId,
      name: 'research',
      answer,
      announcement: acknowledgement,
      done: true,
    }),
  },
  {
    name: 'a completion message when there is no text or structured content',
    content: [],
    omitStructured: true,
  },
])('delivers $name', async ({ content, text, omitStructured }) => {
  const app = setup({ content: [...content], ...(omitStructured ? { omitStructured } : {}) });
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  const done = delivered(app.runtime, id);
  app.server.set('completed');
  await done;
  expect(notices(app.runtime, id)[0]?.data.text).toBe(
    text ?? `Task completed. Read the full result with status using id ${receiptId(receipt)}.`,
  );
  const lookup = outcome(await app.runtime.tools.invoke('status', statusArgs(receiptId(receipt))))
    .result as { result: { output: string } };
  const saved = JSON.parse(lookup.result.output) as { structuredContent?: JsonValue };
  expect(saved).toMatchObject({ content });
  if (omitStructured) expect(saved.structuredContent).toBeUndefined();
  else expect(saved.structuredContent).toMatchObject({ answer });
});

for (const [state, text] of [
  ['cancelled', 'Task cancelled: The other session stopped the task.'],
  ['expired', 'Task expired: Task not found'],
] as const) {
  test(`reports an MCP task as ${state}`, async () => {
    const app = setup();
    const { receipt } = await ask(app);
    const id = app.runtime.messages.ports.sessionId;
    const done = delivered(app.runtime, id);
    if (state === 'cancelled') {
      const { callId } = receipt.result as { callId: string };
      const cancellation = await app.runtime.tools.invoke('mcp_task_cancel', { call_id: callId });
      expect(outcome(cancellation).result).toEqual({ status: 'cancelled', taskId });
      expect(app.server.requests.map(({ method }) => method)).toContain('tasks/cancel');
    } else app.server.set('expired');
    await done;
    expect(notices(app.runtime, id)[0]?.data.text).toBe(text);
    expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
  });
}

test('lost MCP receipt is recovered after restart with identical arguments and no transcript proof', async () => {
  const app = setup();
  app.server.loseReceipt();
  await app.runtime.mcp.load('sessions');
  await client(app.runtime.url, cleanup);
  app.peer.receive({ type: 'session.input_transcript.delta', delta: 'Ask which build to use.' });
  const receipt = await question(app.peer, 'question');
  expect(receipt.result).toMatchObject({ status: 'dispatching', reason: 'http_503' });
  const id = app.runtime.messages.ports.sessionId;
  app.close();
  const next = app.launch();
  next.runtime.store.transcript(id, {
    role: 'user',
    origin: 'typed',
    hearing: 'received',
    text: 'A later question.',
  });
  const done = delivered(next.runtime, id);
  app.server.set('completed');
  await done;
  expect(app.server.calls).toHaveLength(2);
  expect(app.server.calls[0]).toMatchObject(askInput);
  expect((app.server.calls[0] as { request_id: string }).request_id).toMatch(/^call_/);
  expect(app.server.calls[1]).toEqual(app.server.calls[0]);
  expect(app.server.proofs.filter((proof) => proof !== undefined)).toEqual([]);
  expect(notices(next.runtime, id)).toHaveLength(1);
}, 10000);

function waitFor(runtime: App['runtime'], condition: () => boolean) {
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

function receiptId(receipt: Awaited<ReturnType<typeof question>>) {
  return (receipt.result as { callId: string }).callId;
}

test('Gemini receives a delayed MCP task reply as quoted text at an idle boundary', async () => {
  const options = workspace('');
  put(
    join(options.home, 'config.toml'),
    await Bun.file('examples/gemini-live/profile.toml').text(),
  );
  const server = taskServer();
  configure(options.home, server.url);
  const peer = geminiPeer();
  const time = virtualTime();
  const runtime = start(options, { liveSockets: peer.factory, liveScheduler: time.scheduler });
  cleanup.push(() => runtime.close());
  await runtime.mcp.load('sessions');
  await client(runtime.url, cleanup);
  const id = runtime.messages.ports.sessionId;
  const receipt = peer.result('question');
  peer.call({
    id: 'question',
    name: 'mcp_call',
    args: { name: 'sessions__ask_session', arguments: JSON.stringify(askInput) },
  });
  expect(await receipt).toMatchObject({
    response: { output: { status: 'succeeded', result: { taskId, acknowledgement } } },
  });
  const done = delivered(runtime, id);
  server.set('completed');
  await done;
  peer.status('idle');
  const sent = () => peer.inputs().flatMap(({ texts }) => texts.map((text) => ({ text })));
  for (
    let tries = 0;
    !sent().some(({ text }) => text.includes('already in your')) && tries < 400;
    tries++
  ) {
    time.advance(1000);
    await Bun.sleep(5);
  }
  const parts = sent();
  const payloads = parts.filter(({ text }) => text.includes(answer));
  // One path: the full text enters as the silent tool result, the announcement only points to it.
  expect(payloads).toHaveLength(1);
  const { external } = JSON.parse(payloads[0]!.text) as {
    external: { source: string; text: string };
  };
  expect(external.source).toBe('mcp:sessions/ask_session');
  expect(external.text).toBe(answer);
  const hint = parts.find(({ text }) => text.includes('already in your context'))!;
  expect(
    JSON.parse((JSON.parse(hint.text) as { external: { text: string } }).external.text),
  ).toMatchObject({ sender: 'sessions' });
  expect(
    runtime.store.conversations
      .history(id)
      .filter(({ toolEvent }) => toolEvent)
      .map(({ toolEvent }) => toolEvent?.state),
  ).toEqual(['running', 'waiting_reply', 'completed']);
});

test('provider poll interval changes apply while input is pending, and a remote cancellation closes it', async () => {
  const time = virtualTime();
  const app = setup({ refuseCancel: true, inputPollIntervalMs: 400 }, 'http', time);
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  const callId = receiptId(receipt);
  const task = () => app.runtime.store.remoteMcp.read(id, callId)?.data.remoteTask;
  expect(Date.parse(task()!.nextPollAt!) - Date.parse(time.clock.now())).toBe(250);
  app.server.set('input_required');
  time.advance(250);
  await waitFor(
    app.runtime,
    () => app.runtime.store.remoteMcp.pending(id)[0]?.data.remoteTask?.state === 'input_required',
  );
  const firstPollAt = Date.parse(time.clock.now());
  expect(Date.parse(task()!.nextPollAt!) - firstPollAt).toBe(400);
  const rejected = await app.runtime.tools.invoke('mcp_task_cancel', { call_id: callId });
  expect(outcome(rejected).result).toMatchObject({ status: 'failed' });
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(1);
  expect(notices(app.runtime, id)).toHaveLength(1);
  expect(notices(app.runtime, id)[0]?.data.text).toBe(`Task requires input. Call ID: ${callId}.`);
  expect(outcome(await app.runtime.tools.invoke('status', statusArgs(null))).result).toMatchObject({
    mcp: { tasks: [{ taskId, state: 'input_required' }] },
  });
  const done = waitFor(
    app.runtime,
    () => app.runtime.store.remoteMcp.read(id, callId)?.data.remoteTask?.state === 'cancelled',
  );
  app.server.set('cancelled');
  time.advance(399);
  expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(1);
  expect(task()?.state).toBe('input_required');
  time.advance(1);
  await done;
  expect(notices(app.runtime, id).at(-1)?.data.text).toBe(
    'Task cancelled: The other session stopped the task.',
  );
  const polls = app.server.requests.filter(({ method }) => method === 'tasks/get');
  expect(polls).toHaveLength(2);
  expect(polls.map(({ state }) => state)).toEqual(['input_required', 'cancelled']);
  expect(polls[1]!.at - polls[0]!.at).toBeGreaterThanOrEqual(175);
  expect(
    outcome(await app.runtime.tools.invoke('mcp_task_cancel', { call_id: callId })).result,
  ).toEqual({ status: 'unavailable' });
});

test('duplicate receipts share one journal result and large output stays pageable after another restart', async () => {
  const remoteId = 'résultat';
  const text = answer.repeat(900);
  const app = setup({ taskId: remoteId, answer: text });
  const { receipt } = await ask(app);
  const repeated = await question(app.peer, 'repeated');
  expect(receiptId(repeated)).toEqual(receiptId(receipt));
  const id = app.runtime.messages.ports.sessionId;
  const done = delivered(app.runtime, id);
  app.server.set('completed');
  await done;
  app.close();
  const next = app.launch().runtime;
  const resultId = receiptId(receipt);
  const read = async (offset: number) =>
    (
      outcome(await next.tools.invoke('status', statusArgs(resultId, { offset }))).result as {
        result: { output: string; nextOffset: number | null };
      }
    ).result;
  const lookup = outcome(await next.tools.invoke('status', statusArgs(resultId))).result;
  expect(lookup).toMatchObject({
    task: { callId: resultId, state: 'completed' },
    result: { resultId },
  });
  let page = await read(0);
  let output = page.output;
  while (page.nextOffset !== null) {
    page = await read(page.nextOffset);
    output += page.output;
  }
  expect(JSON.parse(output)).toMatchObject({ content: [{ text }] });
  const [notice] = notices(next, id);
  expect(notices(next, id)).toHaveLength(1);
  expect(notice?.data.text.length).toBeLessThanOrEqual(16000);
  expect(notice?.data.text.startsWith(answer.repeat(100))).toBe(true);
  expect(notice?.data.text.endsWith(`Read the full result with status using id ${resultId}.`)).toBe(
    true,
  );
  expect(
    next.store
      .events(0)
      .some(
        ({ type, data }) =>
          type === 'external.input' &&
          (data as { kind?: string; id?: string }).kind === 'tool_result' &&
          (data as { id?: string }).id === resultId,
      ),
  ).toBe(true);
});

test.each([
  ['failed', 'failed'],
  ['invalid', 'unknown'],
  ['expired', 'expired'],
  ['cancelled', 'cancelled'],
] as const)('MCP poll status %s stays %s after restart', async (remote, final) => {
  const time = virtualTime();
  const app = setup(undefined, 'http', time);
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  const done = delivered(app.runtime, id);
  app.server.set(remote);
  time.advance(250);
  await done;
  expect(app.runtime.store.remoteMcp.read(id, receiptId(receipt))?.data.remoteTask?.state).toBe(
    final,
  );
  if (remote === 'failed')
    expect(notices(app.runtime, id)[0]?.data.text).toBe(
      'Task failed: The other session is offline.',
    );
  app.close();
  time.advance(72 * hour);
  app.server.set('completed');
  const { runtime } = app.launch();
  time.advance(0);
  expect(runtime.store.remoteMcp.read(id, receiptId(receipt))?.data.remoteTask?.state).toBe(final);
  expect(time.pending).toBe(0);
  expect(notices(runtime, id)).toHaveLength(1);
  expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(1);
});

test('a different server configured under the same name cannot poll a saved task', async () => {
  const app = setup();
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  app.close();
  const replacement = taskServer();
  configure(app.options.home, replacement.url);
  const next = app.launch();
  await delivered(next.runtime, id);
  expect(next.runtime.store.remoteMcp.read(id, receiptId(receipt))?.data.remoteTask?.state).toBe(
    'unknown',
  );
  // The conversation reads the new server's catalog. The saved handle never reaches it.
  expect(replacement.requests.filter(({ method }) => method.startsWith('tasks/'))).toEqual([]);
  expect(replacement.requests.filter(({ method }) => method === 'tools/call')).toEqual([]);
});

async function saveTaskServer(runtime: App['runtime'], url: URL): Promise<unknown> {
  const response = await fetch(runtime.url + 'v1/settings/mcp/connection', {
    method: 'PUT',
    headers: { Origin: new URL(runtime.url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ server: 'sessions', url: new URL('mcp', url).href, oauth: false }),
  });
  expect(response.status).toBe(200);
  return response.json();
}

async function selectTaskServer(runtime: App['runtime'], selected = true) {
  const settings = (await (await fetch(runtime.url + 'v1/settings/mcp')).json()) as McpSettings;
  const revision = settings.servers.find(({ name }) => name === 'sessions')?.selectionRevision;
  const response = await fetch(runtime.url + 'v1/settings/mcp/selection', {
    method: 'PUT',
    headers: { Origin: new URL(runtime.url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ server: 'sessions', revision, selected }),
  });
  expect(response.status).toBe(200);
}

test('a deselected server can finish its stored task across restart without taking new calls', async () => {
  const time = virtualTime();
  const app = setup(undefined, 'managed', time);
  await saveTaskServer(app.runtime, app.server.url);
  await selectTaskServer(app.runtime);
  const {
    connection: { ws, closed },
    receipt,
  } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId } });
  await selectTaskServer(app.runtime, false);
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  app.close();
  const next = app.launch().runtime;
  expect(await next.mcp.load('sessions')).toEqual({ status: 'unavailable' });
  const done = delivered(next, id);
  app.server.set('completed');
  time.advance(250);
  await done;
  expect(next.store.remoteMcp.read(id, receiptId(receipt))?.data.remoteTask?.state).toBe(
    'completed',
  );
  expect(app.server.calls).toHaveLength(1);
});

test('a saved address change under the same name never sends the old handle to the new server', async () => {
  const time = virtualTime();
  const app = setup(undefined, 'managed', time);
  const replacement = taskServer({ now: time.clock.now });
  expect(await saveTaskServer(app.runtime, app.server.url)).toEqual({
    saved: true,
    restartRequired: false,
  });
  await selectTaskServer(app.runtime);
  const {
    connection: { ws, closed },
    receipt,
  } = await ask(app);
  expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId, acknowledgement } });
  const id = app.runtime.messages.ports.sessionId;
  const callId = receiptId(receipt);
  expect(await saveTaskServer(app.runtime, replacement.url)).toEqual({
    saved: true,
    restartRequired: true,
  });
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  const task = () => app.runtime.store.remoteMcp.read(id, callId)?.data.remoteTask;
  const polls = () => app.server.requests.filter(({ method }) => method === 'tasks/get').length;
  time.advance(250);
  while (polls() < 1) await Bun.sleep(5);
  expect(task()?.state).toBe('working');
  expect(polls()).toBe(1);
  expect(replacement.requests).toEqual([]);
  app.close();

  time.advance(72 * hour);
  replacement.set('completed');
  const { runtime } = app.launch();
  const done = delivered(runtime, id);
  time.advance(10000);
  await done;
  expect(runtime.store.remoteMcp.read(id, callId)?.data.remoteTask?.state).toBe('unknown');
  expect(time.pending).toBe(0);
  expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(1);
  expect(app.server.calls).toHaveLength(1);
  expect(replacement.requests).toEqual([]);
  expect(await runtime.mcp.load('sessions')).toEqual({ status: 'unavailable' });
  await selectTaskServer(runtime);
  expect(await runtime.mcp.load('sessions')).toMatchObject({ status: 'ready' });
  expect(replacement.requests.map(({ method }) => method)).toContain('tools/list');
  expect(replacement.requests.filter(({ method }) => method.startsWith('tasks/'))).toEqual([]);
  expect(replacement.calls).toEqual([]);
});

test('a running call keeps the status checks quick, and a hang-up slows them', async () => {
  const time = virtualTime();
  const app = setup(undefined, 'http', time);
  const {
    connection: { ws, closed },
    receipt,
  } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  const callId = receiptId(receipt);
  const task = () => app.runtime.store.remoteMcp.read(id, callId)?.data.remoteTask;
  const pause = () => Date.parse(task()!.nextPollAt!) - Date.parse(task()!.lastAnsweredAt!);
  const nextAnswer = async (ms: number) => {
    const before = task()?.lastAnsweredAt;
    time.advance(ms);
    // An unchanged answer is no event, so the record is read until it shows the next one.
    while (task()?.lastAnsweredAt === before) await Bun.sleep(5);
  };
  await nextAnswer(5 * 60 * 1000);
  expect(pause()).toBe(5000);
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  await nextAnswer(5000);
  expect(pause()).toBe(30_500);
});

test('deleting the original conversation stops watching a confirmed task', async () => {
  const time = virtualTime();
  const app = setup(undefined, 'http', time);
  const {
    connection: { ws, closed },
    receipt,
  } = await ask(app);
  expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId } });
  ws.send(JSON.stringify({ type: 'finish' }));
  await closed;
  const original = app.runtime.messages.ports.sessionId;
  const path = '/' + conversationId(original);
  expect((await conversationRequest(app.runtime, path, 'DELETE')).status).toBe(200);
  expect(time.pending).toBe(0);
  app.close();
  app.server.set('completed');
  time.advance(72 * hour);
  const { runtime } = app.launch();
  time.advance(0);
  expect(time.pending).toBe(0);
  expect((await conversationRequest(runtime, path)).status).toBe(404);
  expect(app.server.requests.filter(({ method }) => method.startsWith('tasks/'))).toEqual([]);
  expect(app.server.calls).toHaveLength(1);
});

test('a rejected replay records an unknown outcome without fabricating a task receipt', async () => {
  const app = setup();
  app.server.loseReceipt(true);
  await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  const [call] = app.runtime.store.remoteMcp.pending(id);
  app.close();
  const next = app.launch().runtime;
  await waitFor(
    next,
    () => next.store.remoteMcp.read(id, call!.id)?.data.remoteTask?.state === 'unknown',
  );
  expect(app.server.calls).toHaveLength(2);
  expect(app.server.calls[1]).toEqual(app.server.calls[0]);
  expect(next.store.messages(id)).toHaveLength(1);
}, 10000);

test('a failed result transaction leaves the MCP task open and queues one message on recovery', async () => {
  const app = setup();
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  using db = new Database(join(app.options.home, 'state/runtime.sqlite'));
  db.exec(`CREATE TRIGGER reject_notice BEFORE INSERT ON records WHEN NEW.id LIKE 'msg_%'
    BEGIN SELECT RAISE(FAIL, 'Fixture rejected notice'); END`);
  const failed = waitFor(app.runtime, () =>
    app.runtime.store.events(0).some(({ type }) => type === 'mcp.task_poll_failed'),
  );
  app.server.set('completed');
  await failed;
  expect(app.runtime.store.remoteMcp.read(id, receiptId(receipt))?.data.remoteTask?.state).toBe(
    'working',
  );
  expect(notices(app.runtime, id)).toHaveLength(0);
  db.exec('DROP TRIGGER reject_notice');
  app.close();
  const next = app.launch().runtime;
  await delivered(next, id);
  expect(notices(next, id)).toHaveLength(1);
}, 10000);

test('a Tasks server can still return a normal tool result', async () => {
  const app = setup({ immediate: true });
  const { receipt } = await ask(app);
  expect(receipt).toMatchObject({ status: 'succeeded', result: { content: [{ text: answer }] } });
  expect(app.runtime.store.remoteMcp.pending(app.runtime.messages.ports.sessionId)).toHaveLength(0);
  expect(app.server.requests.filter(({ method }) => method === 'tasks/get')).toHaveLength(0);
});

test('a July stdio peer accepts the negotiated request and delivers its final result', async () => {
  const app = setup(undefined, 'stdio');
  const { receipt } = await ask(app);
  expect(receipt).toMatchObject({ status: 'succeeded', result: { taskId, acknowledgement } });
  const id = app.runtime.messages.ports.sessionId;
  await delivered(app.runtime, id);
  expect(notices(app.runtime, id)[0]?.data.text).toBe(answer);
});

test('Ask first requires voice approval before an MCP task can be cancelled', async () => {
  const app = setup();
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  app.runtime.store.approvals.set(app.runtime.store, id, 'ask');
  const output = app.peer.result('cancel');
  app.peer.call('cancel', 'mcp_task_cancel', { call_id: receiptId(receipt) });
  const { external } = JSON.parse((await output).item.output) as { external: { text: string } };
  expect(JSON.parse(external.text)).toMatchObject({ status: 'approval_required' });
  expect(app.server.requests.filter(({ method }) => method === 'tasks/cancel')).toHaveLength(0);
  const request = app.runtime.inputs.list()[0]!;
  const done = delivered(app.runtime, id);
  await app.runtime.inputs.answer({
    requestId: request.requestId,
    optionId: 'allow',
    outcome: 'answered',
  });
  await done;
  expect(app.server.requests.filter(({ method }) => method === 'tasks/cancel')).toHaveLength(1);
});

test('a task poll that needs authentication pauses and resumes with the same account', async () => {
  const app = setup();
  const { receipt } = await ask(app);
  const id = app.runtime.messages.ports.sessionId;
  const callId = receiptId(receipt);
  app.server.set('needs auth');
  await waitFor(
    app.runtime,
    () => app.runtime.store.remoteMcp.read(id, callId)?.data.remoteTask?.waitingForAuth === true,
  );
  expect(notices(app.runtime, id)).toHaveLength(0);
  const done = delivered(app.runtime, id);
  app.server.set('completed');
  await done;
  expect(app.runtime.store.remoteMcp.read(id, callId)?.data.remoteTask?.state).toBe('completed');
}, 10000);

const traceparent = /^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/;
const operationKey = 'io.github.oborchers.open-voice-harness/operationId';

function until(condition: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (condition()) resolve();
      else if (Date.now() - started > 8000) reject(new Error('condition not reached'));
      else return;
      clearInterval(timer);
    }, 20);
    cleanup.push(() => clearInterval(timer));
  });
}

test(`diagnostic context reaches call, status and cancel requests`, async () => {
  const time = virtualTime();
  const app = setup({ distinctTasks: true }, 'http', time, 'diagnostic_context=true');
  await app.runtime.mcp.load('sessions');
  const connection = await client(app.runtime.url, cleanup);
  const [first, second] = await Promise.all([
    question(app.peer, 'first'),
    question(app.peer, 'second'),
  ]);
  const callIds = [receiptId(first), receiptId(second)];
  expect(new Set(callIds).size).toBe(2);
  const taskIds = new Map(callIds.map((id, index) => [`${taskId}-${index + 1}`, id]));
  const { metas } = app.server;
  const sessionId = app.runtime.messages.ports.sessionId;
  expect(metas.filter(({ method }) => method === 'tools/call')).toHaveLength(2);
  time.advance(250);
  while (metas.filter(({ method }) => method === 'tasks/get').length < 2) await Bun.sleep(5);
  const cancellation = await app.runtime.tools.invoke('mcp_task_cancel', {
    call_id: callIds[0]!,
  });
  expect(outcome(cancellation).result).toMatchObject({ status: 'cancelled' });
  connection.ws.send(JSON.stringify({ type: 'finish' }));
  await connection.closed;
  // A restart ends the first process. The later status request keeps the call ID.
  const beforeRestart = metas.length;
  app.close();
  const restarted = app.launch();
  app.server.set('completed');
  const afterRestart = () =>
    metas
      .slice(beforeRestart)
      .filter(({ method, taskId: id }) => method === 'tasks/get' && id === `${taskId}-2`);
  time.advance(250);
  await waitFor(
    restarted.runtime,
    () =>
      restarted.runtime.store.remoteMcp.read(sessionId, callIds[1]!)?.data.remoteTask?.state ===
      'completed',
  );
  const later = afterRestart();
  expect(restarted.runtime.messages.ports.sessionId).toBe(sessionId);
  expect(later.every(({ meta }) => meta[operationKey] === callIds[1])).toBe(true);
  expect(metas.every(({ meta }) => meta[conversationKey] === conversationId(sessionId))).toBe(true);
  expect(later.length).toBeGreaterThan(0);

  const spans = new Set<string>();
  const traces = new Map<string, Set<string>>();
  for (const { method, taskId: id, meta } of metas) {
    const header = meta['traceparent'] as string;
    expect(header).toMatch(traceparent);
    const [, trace, span] = header.split('-') as [string, string, string];
    expect(spans.has(span)).toBe(false);
    spans.add(span);
    const operation = meta[operationKey] as string;
    if (method !== 'tools/call') expect(operation).toBe(taskIds.get(id!)!);
    else expect(callIds).toContain(operation);
    traces.set(operation, (traces.get(operation) ?? new Set()).add(trace));
    expect('ovh/userTranscript' in meta).toBe(false);
    // Nothing was said: the list is empty on the call and absent from status and cancel.
    expect(meta[callerWordsKey]).toEqual(method === 'tools/call' ? [] : undefined);
  }
  expect([...traces.keys()].sort()).toEqual([...callIds].sort());
  expect(new Set(metas.map(({ method }) => method))).toEqual(
    new Set(['tools/call', 'tasks/get', 'tasks/cancel']),
  );
  const first_ = traces.get(callIds[0]!)!;
  const second_ = traces.get(callIds[1]!)!;
  expect(first_.size).toBe(1);
  expect([...first_][0]).not.toBe([...second_][0]);
  const observed = restarted.runtime.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .map(
      ({ data }) => data as { phase: string; method?: string; spanId?: string; callId?: string },
    );
  const observedSpans = new Set(observed.flatMap(({ spanId }) => (spanId ? [spanId] : [])));
  for (const span of spans) expect(observedSpans.has(span)).toBe(true);
  for (const method of ['tools/call', 'tasks/get', 'tasks/cancel'])
    expect(observed.some((item) => item.method === method && item.callId)).toBe(true);
}, 15000);

test('the exported trace is the one the server got, and keeps the late result after a restart', async () => {
  const bodies: ExportBody[] = [];
  const collector = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      bodies.push((await request.json()) as ExportBody);
      return Response.json({});
    },
  });
  cleanup.push(() => void collector.stop(true));
  const time = virtualTime();
  const telemetry = `[server.telemetry]\nenabled=true\nendpoint="${collector.url.origin}"`;
  const app = setup({}, 'http', time, 'diagnostic_context=true', telemetry);
  const { connection, receipt } = await ask(app);
  const callId = receiptId(receipt);
  const exported = () => spansOf(bodies).map((span) => span.name);
  await until(() => exported().includes('mcp.dispatch') && exported().includes('tool.accepted'));
  connection.ws.send(JSON.stringify({ type: 'finish' }));
  await connection.closed;
  app.close();
  app.server.set('completed');
  app.launch();
  time.advance(1000);
  await until(() => exported().includes('task.completed'));
  const spans = spansOf(bodies);
  const sent = app.server.metas.find(({ method }) => method === 'tools/call')!.meta['traceparent'];
  const [, trace, span] = (sent as string).split('-') as [string, string, string];
  expect(spans.find(({ name }) => name === 'mcp.dispatch')).toMatchObject({
    traceId: trace,
    spanId: span,
  });
  const own = spans.filter(({ attributes }) =>
    attributes.some(({ value }) => value.stringValue === callId),
  );
  expect(own.map(({ name }) => name)).toContain('task.completed');
  expect(new Set(own.map(({ traceId }) => traceId))).toEqual(new Set([trace]));
  expect(exported()).not.toContain('tool.succeeded');
  expect(app.server.metas.every(({ meta }) => String(meta['traceparent']).includes(trace))).toBe(
    true,
  );
  expect(JSON.stringify(bodies)).not.toContain(answer);
}, 15000);

test('diagnostic context stays off unless the server enables it', async () => {
  const app = setup({}, 'http');
  const { receipt } = await ask(app);
  const callId = receiptId(receipt);
  await until(() => app.server.metas.some(({ method }) => method === 'tasks/get'));
  const cancelled = await app.runtime.tools.invoke('mcp_task_cancel', { call_id: callId });
  expect(outcome(cancelled).result).toMatchObject({ status: 'cancelled' });
  expect(app.server.metas.map(({ method }) => method)).toContain('tasks/cancel');
  for (const { meta } of app.server.metas) {
    expect(meta).not.toHaveProperty('traceparent');
    expect(meta).not.toHaveProperty([operationKey]);
    expect(meta).not.toHaveProperty([conversationKey]);
    expect(meta).not.toHaveProperty([callerWordsKey]);
  }
  const observed = app.runtime.store.events(0).filter(({ type }) => type === 'mcp.observation');
  expect(
    observed.some(({ data }) => 'traceId' in (data as object) || 'method' in (data as object)),
  ).toBe(false);
});

test('a lost receipt repeats the call with the same operation ID and a new span', async () => {
  const app = setup({}, 'http', undefined, 'diagnostic_context=true');
  app.server.loseReceipt();
  await app.runtime.mcp.load('sessions');
  await client(app.runtime.url, cleanup);
  const receipt = await question(app.peer, 'question');
  expect(receipt.result).toMatchObject({ status: 'dispatching', reason: 'http_503' });
  const id = app.runtime.messages.ports.sessionId;
  app.close();
  const next = app.launch();
  const done = delivered(next.runtime, id);
  app.server.set('completed');
  await done;
  const calls = app.server.metas.filter(({ method }) => method === 'tools/call');
  expect(calls).toHaveLength(2);
  const [first, second] = calls.map(({ meta }) => meta);
  expect(first![operationKey]).toMatch(/^call_/);
  expect(second![operationKey]).toBe(first![operationKey] as string);
  expect(first![conversationKey]).toBe(conversationId(id));
  expect(second![conversationKey]).toBe(conversationId(id));
  expect(second!['traceparent']).not.toBe(first!['traceparent']);
  // Like attachments, the words go with the first attempt only.
  expect(first![callerWordsKey]).toEqual([]);
  expect(second).not.toHaveProperty([callerWordsKey]);
  expect((app.server.calls[0] as { request_id: string }).request_id).toBe(
    first![operationKey] as string,
  );
  const polls = app.server.metas.filter(({ method }) => method === 'tasks/get');
  expect(polls.length).toBeGreaterThan(0);
  expect(polls.every(({ meta }) => meta[operationKey] === first![operationKey])).toBe(true);
  expect(polls.every(({ meta }) => meta[conversationKey] === conversationId(id))).toBe(true);
}, 10000);

test('a stdio peer receives the diagnostic context on its status check', async () => {
  const app = setup(undefined, 'stdio', undefined, 'diagnostic_context=true');
  const id = app.runtime.messages.ports.sessionId;
  const { receipt } = await ask(app);
  const done = delivered(app.runtime, id);
  await done;
  const text = notices(app.runtime, id)[0]!.data.text;
  const callId = receiptId(receipt);
  expect(text).toMatch(
    new RegExp(`^${answer} \\[${callId} ${conversationId(id)} 00-[0-9a-f]{32}-[0-9a-f]{16}-00\\]$`),
  );
}, 10000);

const attachmentsKey = 'io.github.oborchers.open-voice-harness/attachments';
const callerWordsKey = 'io.github.oborchers.open-voice-harness/callerWords';

async function upload(app: App, index: number): Promise<ConversationAttachment> {
  const session = app.runtime.messages.ports.sessionId;
  const response = await fetch(
    new URL(`/v1/conversations/${conversationId(session)}/attachments`, app.runtime.url),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `attachment-${index}` },
      body: JSON.stringify({ name: `shot-${index}.png`, mediaType: 'image/png', data: 'AAECAw==' }),
    },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as ConversationAttachment;
}

/** The user sends the files in one typed message, as the web app records it. */
function send(app: App, files: ConversationAttachment[], role: 'user' | 'assistant' = 'user') {
  app.runtime.store.conversations.append(app.runtime.messages.ports.sessionId, {
    role,
    origin: role === 'user' ? 'typed' : 'voice',
    hearing: role === 'user' ? 'received' : 'played',
    text: role === 'user' ? 'Look at this' : 'I will pass it on',
    attachments: files.map(({ kind, reference, name, mediaType }) => ({
      kind,
      reference,
      name,
      mediaType,
    })),
  });
}

function callMeta(app: App) {
  return app.server.metas.find(({ method }) => method === 'tools/call')!.meta;
}

test('a forwarded call names images shared during the call even after a spoken reply', async () => {
  const app = setup(undefined, 'http', undefined, 'diagnostic_context=true');
  const old = await upload(app, 0);
  send(app, [old]);
  await app.runtime.mcp.load('sessions');
  await client(app.runtime.url, cleanup);
  const fresh = await Promise.all([1, 2].map((index) => upload(app, index)));
  const session = app.runtime.messages.ports.sessionId;
  const response = await fetch(
    new URL(`/v1/conversations/${conversationId(session)}/messages`, app.runtime.url),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'share-images' },
      body: JSON.stringify({ text: '', attachments: fresh.map(({ id }) => id) }),
    },
  );
  expect(response.status).toBe(200);
  const message = (await response.json()) as TypedMessage;
  await until(() => app.runtime.store.typed.get(message.id)?.state === 'completed');
  send(app, [], 'assistant');
  await question(app.peer, 'forward-shared-images');
  await until(() => app.server.metas.some(({ method }) => method === 'tasks/get'));
  const listed = callMeta(app)[attachmentsKey] as { id: string; path: string }[];
  expect(listed).toEqual(
    fresh.map(({ id, name, mediaType, size }) => ({
      id,
      name,
      mediaType,
      size,
      path: join(
        app.options.home,
        'state',
        'attachments',
        app.runtime.messages.ports.sessionId,
        id,
      ),
    })),
  );
  for (const { path } of listed) expect(lstatSync(path).isFile()).toBe(true);
  expect(JSON.stringify(callMeta(app))).not.toContain('AAECAw');
  const later = app.server.metas.filter(({ method }) => method !== 'tools/call');
  expect(later.length).toBeGreaterThan(0);
  for (const { meta } of later) expect(meta).not.toHaveProperty([attachmentsKey]);
}, 10000);

test('a forwarded call carries at most ten attachments, the newest ones', async () => {
  const app = setup(undefined, 'http', undefined, 'diagnostic_context=true');
  await app.runtime.mcp.load('sessions');
  await client(app.runtime.url, cleanup);
  const files = await Promise.all(Array.from({ length: 12 }, (_, index) => upload(app, index)));
  send(app, files.slice(0, 7));
  send(app, [], 'assistant');
  send(app, files.slice(7));
  await question(app.peer, 'forward-newest-images');
  const listed = callMeta(app)[attachmentsKey] as { id: string }[];
  expect(listed.map(({ id }) => id)).toEqual(files.slice(2).map(({ id }) => id));
}, 10000);

test('outside a voice call, a forwarded call only names images shared since the last answer', async () => {
  const app = setup(
    { immediate: true, expectClientTasks: false },
    'http',
    undefined,
    'diagnostic_context=true',
  );
  await app.runtime.mcp.load('sessions');
  send(app, [await upload(app, 0)]);
  send(app, [], 'assistant');
  const fresh = await upload(app, 1);
  send(app, [fresh]);
  await app.runtime.tools.invoke('mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify(askInput),
  });
  const listed = callMeta(app)[attachmentsKey] as { id: string }[];
  expect(listed.map(({ id }) => id)).toEqual([fresh.id]);
}, 10000);

test('a call without attachments or without the diagnostic switch carries no list', async () => {
  const quiet = setup(undefined, 'http', undefined, 'diagnostic_context=true');
  await ask(quiet);
  expect(callMeta(quiet)).not.toHaveProperty([attachmentsKey]);
  const off = setup();
  await off.runtime.mcp.load('sessions');
  await client(off.runtime.url, cleanup);
  send(off, [await upload(off, 0)]);
  await question(off.peer, 'forward-with-diagnostics-off');
  expect(callMeta(off)).not.toHaveProperty([attachmentsKey]);
}, 10000);

test('a differently named tool recovers a lost receipt using its integration guarantee', async () => {
  const time = virtualTime();
  const app = setup(
    { toolName: 'enqueue_research', keyArgument: 'operation_key' },
    'http',
    time,
    'idempotency_keys={enqueue_research="operation_key"}',
  );
  app.server.loseReceipt();
  await app.runtime.mcp.load('sessions');
  await client(app.runtime.url, cleanup);
  expect((await question(app.peer, 'question', 'enqueue_research')).result).toMatchObject({
    status: 'dispatching',
  });
  const id = app.runtime.messages.ports.sessionId;
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(1);
  app.close();
  app.server.set('completed');
  const next = app.launch().runtime;
  const done = delivered(next, id);
  time.advance(5000);
  await waitFor(next, () => app.server.calls.length === 2);
  time.advance(250);
  await done;
  expect(app.server.calls).toHaveLength(2);
  expect(app.server.calls[1]).toEqual(app.server.calls[0]);
  expect(app.server.calls[0]).toMatchObject(askInput);
  expect((app.server.calls[0] as { operation_key: string }).operation_key).toMatch(/^call_/);
  expect(notices(next, id).map(({ data }) => data.text)).toEqual([answer]);
});

test('an ask_session without a guarantee keeps its lost receipt unknown across restart', async () => {
  const time = virtualTime();
  const app = setup(undefined, 'http', time, 'idempotency_keys={}');
  app.server.loseReceipt();
  const { receipt } = await ask(app);
  expect(receipt.status).toBe('unknown');
  const id = app.runtime.messages.ports.sessionId;
  expect(app.server.calls[0]).toEqual(askInput);
  expect(app.runtime.store.remoteMcp.pending(id)).toHaveLength(0);
  app.close();
  const next = app.launch().runtime;
  time.advance(25 * hour);
  expect(app.server.calls).toHaveLength(1);
  expect(next.store.remoteMcp.pending(id)).toHaveLength(0);
  expect(notices(next, id)).toHaveLength(0);
});

test('removing the guarantee before restart stops an unacknowledged call without replay', async () => {
  const time = virtualTime();
  const app = setup(undefined, 'http', time);
  app.server.loseReceipt();
  const { receipt } = await ask(app);
  expect(receipt.result).toMatchObject({ status: 'dispatching', reason: 'http_503' });
  const id = app.runtime.messages.ports.sessionId;
  const callId = app.runtime.store.remoteMcp.pending(id)[0]!.id;
  app.close();
  configure(app.options.home, app.server.url, 'idempotency_keys={}');
  const next = app.launch().runtime;
  const done = delivered(next, id);
  time.advance(5000);
  await done;
  expect(app.server.calls).toHaveLength(1);
  expect(next.store.remoteMcp.read(id, callId)?.data.remoteTask?.state).toBe('unknown');
});
