import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { ModelTurn, SessionId, TypedMessage } from '@ovh/core/contracts';
import { statusArgs } from '../fixtures/tool-args';
import { startTestRuntime as start } from '../fixtures/runtime';
import { virtualTime } from '../unit/time';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { answer, taskId, taskServer } from './mcp-task-peer';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

type Provider = 'gpt-live' | 'gemini-live';
const hour = 60 * 60 * 1000;
const send = {
  name: 'sessions__ask_session',
  arguments: JSON.stringify({ name: 'research', text: 'Which build?' }),
};
const retrying = { status: 'dispatching', reason: 'http_503' };

const gptProfile = `[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
`;

/** A text model that sends one request to the session and then answers in text. */
function textModel(results: unknown[]) {
  let turns = 0;
  return {
    turn: ({ exchanges }: ModelTurn) => {
      const answered = exchanges.at(-1)?.results[0];
      if (answered) results.push(outcome(answered));
      return Promise.resolve(
        turns++ === 0
          ? {
              text: '',
              toolCalls: [{ id: 'send', name: 'mcp_call', input: send }],
              finish: 'tools' as const,
            }
          : { text: 'Noted.', toolCalls: [], finish: 'stop' as const },
      );
    },
  };
}

async function setup(adapter: Provider) {
  const options = workspace(
    adapter === 'gpt-live' ? `[profile.approvals]\nmode="auto"\n${gptProfile}` : '',
  );
  if (adapter === 'gemini-live')
    put(
      join(options.home, 'config.toml'),
      await Bun.file('examples/gemini-live/profile.toml').text(),
    );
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
  const time = virtualTime();
  const gpt = provider();
  const gemini = geminiPeer();
  const typedResults: unknown[] = [];
  const runtime = start(options, {
    liveSockets: adapter === 'gpt-live' ? gpt.factory : gemini.factory,
    textModel: textModel(typedResults),
    remoteTaskTiming: time,
  });
  cleanup.push(() => runtime.close());
  await runtime.mcp.load('sessions');
  const id = runtime.messages.ports.sessionId;

  /** What the voice model gets back for its call. */
  async function speak(): Promise<unknown> {
    await client(runtime.url, cleanup);
    if (adapter === 'gemini-live') {
      const reply = gemini.result('send');
      gemini.call({ id: 'send', name: 'mcp_call', args: send });
      return (await reply).response.output;
    }
    const reply = gpt.result('send');
    gpt.call('send', 'mcp_call', send);
    const { item } = await reply;
    return outcome((JSON.parse(item.output) as { external: { text: string } }).external);
  }
  /** What the text model gets back for the call of a typed message. */
  async function type(): Promise<unknown> {
    const response = await fetch(`${runtime.url}v1/conversations/${conversationId(id)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ text: 'Ask research which build to use.' }),
    });
    const message = (await response.json()) as TypedMessage;
    await until(() => runtime.store.typed.get(message.id)?.state === 'completed');
    return typedResults[0];
  }
  return { runtime, server, time, id, speak, type };
}

async function until(condition: () => boolean) {
  while (!condition()) await Bun.sleep(5);
}

type App = Awaited<ReturnType<typeof setup>>;

function journal({ runtime, id }: App) {
  const [call] = runtime.store.remoteMcp.pending(id);
  return call!;
}
function record({ runtime, id }: App, callId: string) {
  return runtime.store.remoteMcp.read(id, callId)!;
}
function entries({ runtime }: App, session: SessionId) {
  return runtime.store.conversations
    .history(session)
    .flatMap(({ toolEvent }) =>
      toolEvent?.kind === 'tool_result' || toolEvent?.kind === 'task_reply'
        ? [`${toolEvent.kind}:${toolEvent.state}`]
        : [],
    );
}
async function status({ runtime }: App, callId: string) {
  return outcome(await runtime.tools.invoke('status', statusArgs(callId))).result;
}

const paths = [
  ['gpt-live', 'speak'],
  ['gemini-live', 'speak'],
  ['gpt-live', 'type'],
  ['gemini-live', 'type'],
] as const;

test.each(paths)(
  '%s, %s: one 503 is repeated and never reported as unknown',
  async (adapter, way) => {
    const app = await setup(adapter);
    app.server.loseReceipt();
    const received = await app[way]();
    const callId = journal(app).id;
    expect(received).toMatchObject({ status: 'succeeded', result: { ...retrying, callId } });
    expect(record(app, callId)).toMatchObject({
      state: 'succeeded',
      data: { remoteTask: { state: 'dispatching' } },
    });
    expect(entries(app, app.id)).toEqual(['tool_result:waiting_reply']);
    expect(await status(app, callId)).toMatchObject({ task: { state: 'dispatching' } });

    app.time.advance(5000);
    await until(() => record(app, callId).data.remoteTask?.taskId === taskId);
    expect(app.server.calls).toHaveLength(2);
    expect(app.server.calls[1]).toEqual(app.server.calls[0]);
    expect(await status(app, callId)).toMatchObject({ task: { state: 'working' } });

    app.server.set('completed');
    app.time.advance(1000);
    await until(() => entries(app, app.id).includes('task_reply:completed'));
    expect(entries(app, app.id)).toEqual(['tool_result:waiting_reply', 'task_reply:completed']);
    expect(record(app, callId).state).toBe('succeeded');
    expect(app.runtime.store.messages(app.id).map(({ data }) => data)).toMatchObject([
      { text: answer },
    ]);
    expect(app.server.calls).toHaveLength(2);
  },
  15000,
);

test('repeats that all fail keep one key and end unknown after a day', async () => {
  const app = await setup('gpt-live');
  app.server.loseEveryReceipt();
  expect(await app.speak()).toMatchObject({ result: retrying });
  const callId = journal(app).id;
  const failures = () => record(app, callId).data.remoteTask?.retries;
  for (const [delay, count] of [
    [5000, 2],
    [10000, 3],
    [25 * hour, 4],
  ] as const) {
    app.time.advance(delay);
    await until(() => failures() === count);
  }
  app.time.advance(0);
  await until(() => record(app, callId).data.remoteTask?.state === 'unknown');

  expect(app.server.calls).toHaveLength(4);
  for (const repeat of app.server.calls) expect(repeat).toEqual(app.server.calls[0]);
  expect(entries(app, app.id)).toEqual(['tool_result:waiting_reply', 'task_reply:unknown']);
  expect(await status(app, callId)).toMatchObject({ task: { state: 'unknown' } });
  app.time.advance(25 * hour);
  expect(app.server.calls).toHaveLength(4);
});
