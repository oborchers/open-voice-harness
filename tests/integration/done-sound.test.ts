import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, provider, restarted } from './live-tool-helper';
import { cleanup, httpPeer, outcome, put, workspace } from './mcp-helpers';
import { taskServer } from './mcp-task-peer';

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
[profile.agents.desk]
backend="pull"
sender="desk"
`;
const inputSchema = { type: 'object', properties: {}, required: [], additionalProperties: false };
const tool = (name: string, readOnly = false) => ({
  name,
  inputSchema,
  ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
});

async function app(mcp: string) {
  const options = workspace(profile);
  put(join(options.home, 'mcp.toml'), `config_version=1\n${mcp}`);
  const peer = provider();
  const runtime = start(options, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  const voice = await client(runtime.url, cleanup);
  const dones = () => voice.received.filter(({ type }) => type === 'done').length;
  const call = async (id: string, name: string, input: JsonValue) => {
    const output = peer.result(id);
    // The provider opens every response before its calls, so no continuation stays awaited.
    peer.event({ type: 'response.created', response: { id: `response_${id}` } });
    peer.call(id, name, input);
    const { item } = await output;
    const { external } = JSON.parse(item.output) as { external: { text: string } };
    return outcome(external);
  };
  /** The notes that tell the voice model to confirm a passed on request. */
  const notes = () =>
    peer.requests.filter(
      ({ type, content }) =>
        type === 'session.instructions.append' &&
        String(content).startsWith('What was sent so far is passed on and confirmed.'),
    ).length;
  /** Everything the server sent before this sound has arrived once it has. */
  const sounded = async (count: number) => {
    for (let tries = 0; dones() < count && tries < 400; tries++) await Bun.sleep(5);
    await Bun.sleep(20);
    return dones();
  };
  const mcpCall = (id: string, name: string, args: JsonValue = {}) =>
    call(id, 'mcp_call', { name, arguments: JSON.stringify(args) });
  let rounds = 0;
  /** The delegated model answers without another call, so the request is finished. */
  const finish = async () => {
    const response = { id: `answer_${++rounds}` };
    peer.event({ type: 'response.created', response });
    peer.event({ type: 'response.completed', response });
    // Two requests never share a tick: the signal reads the state in between.
    await Bun.sleep(5);
  };
  return { runtime, peer, call, mcpCall, sounded, notes, finish };
}

async function plain() {
  const remote = httpPeer({
    tools: [tool('send'), tool('look', true), tool('refuse'), tool('crash')],
    result: (name) => {
      // A reply that is no tool result leaves open whether the tool ran.
      if (name === 'crash') return { content: 'broken' };
      return { content: [{ type: 'text', text: 'ok' }], isError: name === 'refuse' };
    },
  });
  const f = await app(`[servers.remote]\ntransport="http"\nurl="${remote.url}"`);
  await f.runtime.mcp.load('remote');
  return f;
}

test('a confirmed write is reported once; reading, failing and an unknown outcome are not', async () => {
  const f = await plain();
  expect(await f.mcpCall('read', 'remote__look')).toMatchObject({ status: 'succeeded' });
  expect(await f.mcpCall('refused', 'remote__refuse')).toMatchObject({ status: 'failed' });
  expect(await f.mcpCall('lost', 'remote__crash')).toMatchObject({ status: 'unknown' });
  await f.finish();
  expect(await f.sounded(0)).toBe(0);
  expect(f.notes()).toBe(0);
  expect(await f.mcpCall('sent', 'remote__send')).toMatchObject({ status: 'succeeded' });
  expect(f.notes()).toBe(0);
  await f.finish();
  expect(await f.sounded(1)).toBe(1);
  expect(f.notes()).toBe(1);
  // GPT-Live delegates the finished request again, and nothing is reported twice.
  await f.finish();
  expect(f.notes()).toBe(1);
  // The provider repeating its request runs nothing and confirms nothing again.
  f.peer.call('sent', 'mcp_call', { name: 'remote__send', arguments: '{}' });
  await f.mcpCall('after', 'remote__look');
  await f.finish();
  expect(await f.sounded(1)).toBe(1);
  expect(f.notes()).toBe(1);
});

test('several writes of one request are reported once, and only after the last', async () => {
  const f = await plain();
  for (const id of ['one', 'two', 'three']) {
    await f.mcpCall(id, 'remote__send');
    expect(await f.sounded(0)).toBe(0);
  }
  await f.finish();
  expect(await f.sounded(1)).toBe(1);
  expect(f.notes()).toBe(1);
});

test.each(['remote__refuse', 'remote__crash'])(
  'a write that ends with %s silences the request',
  async (name) => {
    const f = await plain();
    await f.mcpCall('first', 'remote__send');
    expect(await f.sounded(0)).toBe(0);
    await f.mcpCall('last', name);
    expect(await f.sounded(0)).toBe(0);
    await f.finish();
    expect(await f.sounded(0)).toBe(0);
    expect(f.notes()).toBe(0);
  },
);

test('a write of a lost provider session is not confirmed into the next one', async () => {
  const f = await plain();
  await f.mcpCall('sent', 'remote__send');
  f.peer.disconnect();
  await restarted(f.peer.requests);
  await f.finish();
  expect(await f.sounded(0)).toBe(0);
  expect(f.notes()).toBe(0);
});

test('a write that ends after its provider session was replaced is not confirmed there', async () => {
  const gate = Promise.withResolvers<void>();
  const called = Promise.withResolvers<void>();
  const remote = httpPeer({
    tools: [tool('send')],
    callGate: gate.promise,
    onCall: () => called.resolve(),
    result: { content: [{ type: 'text', text: 'ok' }] },
  });
  const f = await app(`[servers.remote]\ntransport="http"\nurl="${remote.url}"`);
  await f.runtime.mcp.load('remote');
  f.peer.event({ type: 'response.created', response: { id: 'response_slow' } });
  f.peer.call('slow', 'mcp_call', { name: 'remote__send', arguments: '{}' });
  await called.promise;
  f.peer.disconnect();
  await restarted(f.peer.requests);
  gate.resolve();
  // The sound still says that it went out.
  expect(await f.sounded(1)).toBe(1);
  expect(f.notes()).toBe(0);
});

test('an accepted remote task sounds, and its later answer does not', async () => {
  const server = taskServer();
  const f = await app(
    `[servers.sessions]\ntransport="http"\nidempotency_keys={ask_session="request_id"}\nurl="${server.url}mcp"`,
  );
  await f.runtime.mcp.load('sessions');
  await f.mcpCall('asked', 'sessions__ask_session', { name: 'research', text: 'Which build?' });
  // The task still works in the background, which does not hold the sound.
  await f.finish();
  expect(await f.sounded(1)).toBe(1);
  const id = f.runtime.messages.ports.sessionId;
  const answered = Promise.withResolvers<void>();
  cleanup.push(
    f.runtime.store.subscribe(() => {
      if (!f.runtime.store.remoteMcp.pending(id).length) answered.resolve();
    }),
  );
  server.set('completed');
  await answered.promise;
  expect(await f.sounded(1)).toBe(1);
});

test('an accepted task of an own agent sounds', async () => {
  const f = await plain();
  const result = await f.call('job', 'agent_submit', {
    agent: 'desk',
    prompt: 'Sum up the notes.',
    idempotency_key: 'notes',
  });
  expect(result).toMatchObject({ status: 'succeeded', result: { state: 'accepted' } });
  await f.finish();
  expect(await f.sounded(1)).toBe(1);
  expect(f.notes()).toBe(1);
});
