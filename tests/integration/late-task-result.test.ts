import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { virtualTime } from '../unit/time';
import { answer, taskServer } from './mcp-task-peer';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const askInput = { name: 'research', text: 'Which build?' };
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

type Frame = { type?: string; event_id?: string; content?: string };

async function app() {
  const options = workspace(profile);
  const time = virtualTime();
  const server = taskServer({ now: time.clock.now });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.sessions]\ntransport="http"\nidempotency_keys={ask_session="request_id"}\nurl="${server.url}mcp"\n`,
  );
  const peer = provider();
  const runtime = start(options, {
    liveSockets: peer.factory,
    liveScheduler: time.scheduler,
    remoteTaskTiming: time,
  });
  cleanup.push(() => runtime.close());
  await runtime.mcp.discover('sessions');
  await client(runtime.url, cleanup);
  const id = runtime.messages.ports.sessionId;
  const receipt = peer.result('question');
  peer.call('question', 'mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify(askInput),
  });
  const { item } = await receipt;
  const { callId } = outcome((JSON.parse(item.output) as { external: { text: string } }).external)
    .result as { callId: string };
  const frames = () => peer.requests as Frame[];
  const appended = (type: string) =>
    frames().filter((frame) => frame.type === type && frame.content?.includes(answer));
  /** The announcement points to the silent result and never repeats its text. */
  const announced = () =>
    frames().filter(
      (frame) =>
        frame.type === 'session.commentary.append' &&
        frame.content?.includes('already in your context'),
    );
  const settle = async (ms = 0) => {
    time.advance(ms);
    await Bun.sleep(150);
  };
  /** The idle policy measures a quiet half second on the store clock, which is not virtual. */
  const pause = async () => {
    await settle(300);
    await Bun.sleep(600);
    await settle(300);
  };
  /** The model finishes its reply to the tool output, so only the pause rule can hold a message. */
  const quiet = async () => {
    peer.event({ type: 'response.created', response: { id: 'continued' } });
    peer.event({ type: 'response.completed', response: { id: 'continued' } });
    await settle();
  };
  return {
    server,
    time,
    peer,
    runtime,
    id,
    callId,
    frames,
    appended,
    announced,
    settle,
    pause,
    quiet,
  };
}

test('a result that arrives while the model is busy reaches its context at once, in full', async () => {
  const f = await app();
  // The model has not answered the tool output yet: nothing is delivered at a pause.
  f.server.set('completed');
  await f.settle(1000);
  const results = f.appended('session.thinking.append');
  expect(results).toHaveLength(1);
  const { external } = JSON.parse(results[0]!.content!) as {
    external: { id: string; kind: string; source: string; text: string };
  };
  expect(external).toMatchObject({
    id: f.callId,
    kind: 'tool_result',
    source: 'mcp:sessions/ask_session',
    text: answer,
  });
  expect(f.appended('session.commentary.append')).toHaveLength(0);
});

test('the same result is spoken once at the next pause and never read to the model twice', async () => {
  const f = await app();
  f.server.set('completed');
  await f.settle(1000);
  await f.quiet();
  await f.pause();
  expect(f.appended('session.thinking.append')).toHaveLength(1);
  expect(f.announced()).toHaveLength(1);
  expect(f.appended('session.commentary.append')).toHaveLength(0);
  await f.settle(60000);
  expect(f.appended('session.thinking.append')).toHaveLength(1);
  expect(f.announced()).toHaveLength(1);
  expect(f.appended('session.commentary.append')).toHaveLength(0);
});

test('status returns the bounded result text as a fallback', async () => {
  const f = await app();
  f.server.set('completed');
  await f.settle(1000);
  const lookup = f.peer.result('look');
  f.peer.call('look', 'status', statusArgs(f.callId));
  const { external } = JSON.parse((await lookup).item.output) as { external: { text: string } };
  expect(outcome(external)).toMatchObject({
    status: 'succeeded',
    result: { task: { state: 'completed' }, text: answer },
  });
});

test('a new provider connection in the same call gets the result again, once', async () => {
  const f = await app();
  f.server.set('completed');
  await f.settle(1000);
  f.peer.disconnect();
  await f.settle(5000);
  // The new connection has no context yet, so the announcement speaks the full text, once.
  const reads = () =>
    f.appended('session.thinking.append').length + f.appended('session.commentary.append').length;
  expect(f.appended('session.thinking.append')).toHaveLength(1);
  expect(reads()).toBe(2);
  await f.settle(60000);
  expect(reads()).toBe(2);
});

test('a message that gets no playback evidence does not hold the queue past the first pause', async () => {
  const f = await app();
  await f.quiet();
  f.server.set('completed');
  await f.settle(1000);
  await f.pause();
  const first = f.announced();
  expect(first).toHaveLength(1);
  // The provider takes the commentary and the model answers, but no playback receipt ever comes.
  f.peer.receive({ type: 'session.commentary.appended', client_event_id: first[0]!.event_id });
  f.peer.event({ type: 'response.created', response: { id: 'announcement' } });
  await f.settle(1000);
  f.peer.event({ type: 'response.completed', response: { id: 'announcement' } });
  await f.settle(500);
  const later = 'a later result';
  f.runtime.messages.toolResult('sessions', {
    id: 'call_00000000000000000000000002',
    source: 'mcp:sessions/ask_session',
    kind: 'tool_result',
    time: new Date().toISOString(),
    text: later,
  } as never);
  // No deadline: the pause after the answer ends the attempt and frees the queue.
  await f.pause();
  await f.pause();
  expect(
    f.runtime.store
      .messages(f.id)
      .filter(({ data }) => (data as { text?: string }).text === answer)
      .map(({ state }) => state),
  ).toEqual(['uncertain']);
  expect(
    f
      .frames()
      .filter(
        ({ type, content }) => type === 'session.commentary.append' && content?.includes(later),
      ),
  ).toHaveLength(1);
});
