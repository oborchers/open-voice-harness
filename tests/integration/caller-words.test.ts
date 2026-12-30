import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { CallerWord, JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const key = 'io.github.oborchers.open-voice-harness/callerWords';
const invented = 'Stop the work and leave the figure out.';

function gpt() {
  const peer = provider();
  return {
    ...peer,
    hear: (...parts: string[]) => {
      for (const delta of parts) peer.receive({ type: 'session.input_transcript.delta', delta });
    },
    reply: (delta: string) =>
      peer.receive({
        type: 'session.output_transcript.delta',
        delta,
        response_id: 'response_reply',
      }),
    interrupted(first: string, interjection: string, rest: string) {
      this.hear(first);
      this.reply(interjection);
      this.hear(rest);
    },
    async invoke(id: string, name: string, args: JsonValue) {
      const result = peer.result(id);
      peer.call(id, name, args);
      await result;
    },
  };
}

function gemini() {
  const peer = geminiPeer();
  return {
    ...peer,
    hear: (...parts: string[]) => peer.input(...parts),
    reply: (text: string) => peer.say(text),
    interrupted(first: string, interjection: string, rest: string) {
      const utterance = peer.listen();
      utterance.add(first);
      peer.say(interjection);
      utterance.add(rest);
      utterance.stop();
    },
    async invoke(id: string, name: string, args: JsonValue) {
      const result = peer.result(id);
      peer.call({ id, name, args });
      await result;
    },
  };
}

type Meta = Record<string, unknown>;

async function call(adapter: 'gpt-live' | 'gemini-live') {
  const config = workspace(
    `[profile]
prompt="Test caller words."
[profile.approvals]
mode="auto"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
model="test"
voice="test"
${adapter === 'gpt-live' ? 'responsesModel="test"' : ''}
`,
  );
  const metas: Meta[] = [];
  const remote = httpPeer({
    onMethod(method, params) {
      if (method === 'tools/call') metas.push((params as { _meta?: Meta })._meta ?? {});
    },
  });
  put(
    join(config.home, 'mcp.toml'),
    `config_version=1
[servers.quiet]
transport="http"
url="${remote.url}"
[servers.diagnostic]
transport="http"
diagnostic_context=true
url="${remote.url}"`,
  );
  const peer = adapter === 'gpt-live' ? gpt() : gemini();
  const runtime = start(config, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  const id = runtime.messages.ports.sessionId;
  for (const server of ['quiet', 'diagnostic']) {
    await runtime.mcp.load(server);
    // Gemini calls declared tools only, so these are looked up before the call starts.
    if (adapter === 'gemini-live') await runtime.mcp.discover({ server, query: 'echo' });
  }
  await client(runtime.url, cleanup);
  let calls = 0;
  const forward = async (server = 'diagnostic') => {
    await peer.invoke(`forward_${++calls}`, `${server}__echo`, { text: invented });
    return metas.at(-1)!;
  };
  const words = async () => (await forward())[key] as CallerWord[];
  const typed = (text: string) =>
    runtime.store.transcript(id, { role: 'user', origin: 'typed', hearing: 'received', text });
  return { runtime, peer, forward, words, typed };
}

const said = (words: CallerWord[]) => words.map(({ source, text }) => ({ source, text }));

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} sends what the caller said and typed, not what the model wrote`, async () => {
    const app = await call(adapter);
    expect(await app.words()).toEqual([]);
    app.typed('  Use the second draft.\n');
    app.peer.interrupted('Please add the ', 'Mhm.', 'figure to the paper.');
    app.peer.reply('I will tell the session to leave it out.');
    const first = await app.words();
    expect(said(first)).toEqual([
      { source: 'typed', text: '  Use the second draft.\n' },
      { source: 'voice', text: 'Please add the figure to the paper.' },
    ]);
    const began = app.runtime.store
      .events(0)
      .filter(({ type }) => type === 'conversation.transcript')
      .map(({ data }) => data as { role: string; text: string; time: string })
      .filter(({ role, text }) => role === 'user' && text !== 'figure to the paper.');
    expect(first.map(({ time }) => time)).toEqual(began.map(({ time }) => time));
    expect(first.some(({ truncated }) => truncated)).toBe(false);
    // Every further hand-over of the same request carries the same words.
    expect(await app.words()).toEqual(first);
    expect(await app.forward('quiet')).not.toHaveProperty([key]);
    const observed = app.runtime.store.events(0).filter(({ type }) => type === 'mcp.observation');
    expect(observed.length).toBeGreaterThan(0);
    expect(JSON.stringify(observed)).not.toContain('figure');
  }, 10000);
}

test('the newest words take the room and the oldest one that fits partly keeps its end', async () => {
  const app = await call('gpt-live');
  const long = `${'a'.repeat(3000)}${'😀'.repeat(995)}`;
  app.typed('dropped entirely');
  app.typed(`cut away ${'b'.repeat(2)}tail!`);
  app.typed(long);
  const words = await app.words();
  expect(said(words)).toEqual([
    { source: 'typed', text: 'tail!' },
    { source: 'typed', text: long },
  ]);
  expect(words.map(({ truncated }) => truncated)).toEqual([true, undefined]);
}, 10000);

test('only the last ten contributions count, also across a long stretch of model text', async () => {
  const app = await call('gpt-live');
  for (let index = 1; index <= 12; index++) app.typed(`request ${index}`);
  for (let index = 0; index < 600; index++)
    app.runtime.store.transcript(app.runtime.messages.ports.sessionId, {
      role: 'assistant',
      origin: 'typed',
      hearing: 'received',
      text: 'answer',
    });
  app.typed('request 13');
  const words = await app.words();
  expect(words.map(({ text }) => text)).toEqual(
    Array.from({ length: 10 }, (_, index) => `request ${index + 4}`),
  );
}, 10000);
