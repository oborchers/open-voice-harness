import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import type { AudioControl, JsonValue, TaskId } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';
import { client, geminiPeer, provider } from './live-tool-helper';
import { post, rpc } from './mcp-helper';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const agent = `
[profile.approvals]
mode="auto"
[profile.agents.worker]
backend="fixture"
`;
const speech = Buffer.from(new Int16Array(2400).fill(8000).buffer).toString('base64');

interface Outcome {
  status: string;
  result: { accepted?: boolean; note?: string; taskId?: TaskId };
}
/** A provider with its real adapter, behind a fake socket. */
interface Voice {
  factory: NonNullable<Parameters<typeof start>[1]>['liveSockets'];
  config: string;
  call(id: string, name: string, input: JsonValue): Promise<Outcome>;
  speak(): void;
}

function gpt(): Voice {
  const peer = provider();
  return {
    factory: peer.factory,
    config: `
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
`,
    async call(id, name, input) {
      const output = peer.result(id);
      peer.call(id, name, input);
      const { item } = await output;
      const { external } = JSON.parse(item.output) as { external: { text: string } };
      return JSON.parse(external.text) as Outcome;
    },
    speak: () => peer.receive({ type: 'session.output_audio.delta', delta: speech }),
  };
}

function gemini(): Voice {
  const peer = geminiPeer();
  return {
    factory: peer.factory,
    config: readFileSync('examples/gemini-live/profile.toml', 'utf8').replace(
      /^config_version *= *1$/m,
      '',
    ),
    async call(id, name, input) {
      const output = peer.result(id);
      peer.call({ id, name, args: input });
      return (await output).response.output as unknown as Outcome;
    },
    speak: () =>
      peer.emit({
        serverContent: {
          modelTurn: {
            parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: speech } }],
          },
        },
      }),
  };
}

async function app(voice: Voice) {
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const remote = httpPeer({ callGate: release.promise, onCall: () => entered.resolve() });
  cleanup.push(() => release.resolve());
  const options = workspace(voice.config + agent);
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${remote.url}"`,
  );
  const runtime = start(options, {
    liveSockets: voice.factory!,
    agents: {
      backends: new Map([
        ['fixture', ({ id }) => ({ backend: new FakeAgent(id), connect: () => Promise.resolve() })],
      ]),
    },
  });
  cleanup.push(() => runtime.close());
  await runtime.mcp.load('remote');
  return { runtime, release: release.resolve, entered: entered.promise };
}

/** A browser on the audio channel that reports what its player does. */
async function browser(url: string) {
  const connection = await client(url, cleanup);
  const { ws, welcome } = connection;
  const received: { type: string; reason?: string; action?: string }[] = [];
  ws.addEventListener('message', ({ data }) => {
    if (typeof data === 'string') received.push(JSON.parse(data) as (typeof received)[number]);
  });
  const playing = (active: boolean) => {
    const control: AudioControl = {
      type: 'media_output',
      clientGen: welcome!.clientGen,
      providerGen: welcome!.providerGen,
      playbackEpoch: welcome!.playbackEpoch,
      playing: active,
      time: 0,
    };
    ws.send(JSON.stringify(control));
  };
  return { ...connection, received, playing };
}

/** A WebRTC browser also gets the order to close its media peer after the call's last signal. */
const lastSignal = (received: { type: string }[]) =>
  received.filter(({ type }) => type !== 'rtc.close_requested').at(-1);

const active = async (url: string) =>
  (
    (await (await fetch(url + 'v1/voice/status')).json()) as {
      active: boolean;
    }
  ).active;

for (const [name, voice] of [
  ['GPT-Live', gpt],
  ['Gemini', gemini],
] as const) {
  test(`${name}: the model presses the call keys, and no key turns the microphone on`, async () => {
    const live = voice();
    const { runtime } = await app(live);
    const page = await browser(runtime.url);
    const results = [];
    for (const action of ['microphone_off', 'sound_off', 'sound_on']) {
      const outcome = await live.call(action, 'call_control', { action });
      expect(outcome.status).toBe('succeeded');
      results.push(outcome.result);
    }
    // Exactly what reaches the model: a key that the caller can press again says so.
    expect(results).toEqual([
      {
        accepted: true,
        note: 'Only the caller can turn the microphone on again, with the button, and you are not told when. You hear the caller only while it is on, so once you hear them speak, it is on again.',
      },
      {
        accepted: true,
        note: 'The caller can turn your voice on again with the button at any time, and you are not told when. sound_on turns it on too.',
      },
      { accepted: true },
    ]);
    expect((await live.call('on', 'call_control', { action: 'microphone_on' })).status).not.toBe(
      'succeeded',
    );
    for (let i = 0; i < 40 && page.received.filter(({ type }) => type === 'key').length < 3; i++)
      await Bun.sleep(20);
    expect(page.received.filter(({ type }) => type === 'key').map(({ action }) => action)).toEqual([
      'microphone_off',
      'sound_off',
      'sound_on',
    ]);
    expect(await active(runtime.url)).toBe(true);
  }, 20_000);

  test(`${name}: the model's hang-up plays its last words and leaves running work alone`, async () => {
    const live = voice();
    const { runtime, release, entered } = await app(live);
    const page = await browser(runtime.url);
    const submitted = await live.call('submit', 'agent_submit', {
      agent: 'worker',
      prompt: 'Run the suite',
      idempotency_key: 'one',
    });
    const taskId = submitted.result.taskId!;
    void live.call('slow', 'mcp_call', {
      name: 'remote__echo',
      arguments: JSON.stringify({ text: 'late answer' }),
    });
    await entered;
    live.speak();
    page.playing(true);
    // The held call sends no result, yet the hang-up does not wait for it.
    expect(await live.call('end', 'call_control', { action: 'hang_up' })).toMatchObject({
      status: 'succeeded',
      result: { accepted: true },
    });
    await Bun.sleep(1500);
    expect(await active(runtime.url)).toBe(true);
    const stopped = Date.now();
    page.playing(false);
    await page.closed;
    expect(Date.now() - stopped).toBeGreaterThanOrEqual(900);
    expect(lastSignal(page.received)).toMatchObject({ type: 'connection', reason: 'call_ended' });
    expect(await active(runtime.url)).toBe(false);
    expect((await runtime.agents.status(taskId)).state).toBe('accepted');

    const id = runtime.messages.ports.sessionId;
    const answered = Promise.withResolvers<void>();
    cleanup.push(
      runtime.store.subscribe(() => {
        if (JSON.stringify(runtime.store.messages(id)).includes('late answer')) answered.resolve();
      }),
    );
    release();
    await answered.promise;
  }, 20_000);

  test(`${name}: a lost browser ends a requested hang-up and no later call`, async () => {
    const live = voice();
    const { runtime } = await app(live);
    const page = await browser(runtime.url);
    live.speak();
    page.playing(true);
    await live.call('end', 'call_control', { action: 'hang_up' });
    page.ws.close();
    for (let i = 0; i < 40 && (await active(runtime.url)); i++) await Bun.sleep(20);
    expect(await active(runtime.url)).toBe(false);
    const next = await browser(runtime.url);
    await Bun.sleep(1500);
    expect(await active(runtime.url)).toBe(true);
    expect(next.received.some(({ reason }) => reason === 'call_ended')).toBe(false);
  }, 20_000);
}

test('MCP and REST share one call control, which cannot turn a microphone on', async () => {
  const live = gpt();
  const { runtime } = await app(live);
  const rest = async (action: string) => {
    const response = await fetch(runtime.url + 'v1/call/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    return { status: response.status, body: (await response.json()) as JsonValue };
  };
  const mcp = (action: string) =>
    rpc(runtime.url, 'tools/call', { name: 'call_control', arguments: { action } }, false);
  const refused = { status: 200, body: { accepted: false } };
  for (const action of ['hang_up', 'microphone_off', 'sound_off', 'sound_on'])
    expect(await rest(action)).toEqual(refused);
  expect((await mcp('hang_up')).result['structuredContent']).toEqual({ accepted: false });
  expect((await rest('microphone_on')).status).toBe(400);
  expect((await mcp('microphone_on')).error).toBeDefined();
  const listed = await post(runtime.url, 'tools/list');
  expect(await listed.text()).not.toContain('microphone_on');

  const page = await browser(runtime.url);
  for (const action of ['microphone_off', 'sound_off', 'sound_on'])
    expect(await rest(action)).toEqual({ status: 200, body: { accepted: true } });
  expect((await mcp('sound_off')).result['structuredContent']).toEqual({ accepted: true });
  expect(await rest('hang_up')).toEqual({ status: 200, body: { accepted: true } });
  await page.closed;
  expect(page.received.filter(({ type }) => type === 'key').map(({ action }) => action)).toEqual([
    'microphone_off',
    'sound_off',
    'sound_on',
    'sound_off',
  ]);
  expect(lastSignal(page.received)).toMatchObject({ reason: 'call_ended' });
});
