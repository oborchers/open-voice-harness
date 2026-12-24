import { statusArgs } from '../fixtures/tool-args';
import { exportHearingCapture } from '../../packages/server/src/platform/hearing-capture';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { GptLive, GptWebRtc, webRtcSession } from '@ovh/live';
import { definition } from '@ovh/tools';
import { conversationId, effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
import { LiveConnectionRejected, parseId } from '@ovh/core/contracts';
import { FakeAgent } from '@ovh/agents';
import type {
  AudioWelcome,
  CallStatus,
  LiveConnect,
  LiveSettings,
  LiveSocketEvents,
} from '@ovh/core/contracts';
import { gptSignaling } from '../live/transport';
import { configuredLive } from '../live/configured-adapter';
import { liveInstructionSize } from '../../packages/live/src/instruction-budget';
import { splitForAppend } from '../../packages/live/src/gpt-injection';
import { outcome } from './mcp-helpers';

const offer =
  'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=ice-pwd:synthetic-offer-password\r\n';
const input: LiveConnect = {
  providerGen: 1,
  instructions: profileText('Server instructions'),
  history: [],
  model: 'gpt-live-1.1',
  voice: 'nuri',
  options: { backendModel: 'test-backend' },
};
const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
  delete process.env['OVH_RTC_TEST_KEY'];
});
const example = readFileSync(join(import.meta.dir, '../../examples/german/profile.toml'), 'utf8');
function options(extra = '', profile?: string) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-rtc-'));
  const home = join(root, 'global');
  mkdirSync(home);
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.toml'),
    profile ??
      `config_version=1\n[profile]\nprompt="Server instructions"\n${extra}\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "test-backend"\ntransport = "webrtc"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test-backend"\napi_key = "env:OPENAI_API_KEY"\n`,
  );
  return { cwd: root, home, port: 0 };
}
function browser(url: string) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
  const queue: unknown[] = [];
  let waiter: ((v: unknown) => void) | undefined;
  socket.onmessage = ({ data }) => {
    const event: unknown = typeof data === 'string' ? JSON.parse(data) : data;
    if (waiter) {
      const receive = waiter;
      waiter = undefined;
      receive(event);
    } else queue.push(event);
  };
  const opened = new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('Browser socket failed'));
  });
  const closed = new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
  cleanup.push(() => socket.close());
  const next = () =>
    queue.length
      ? Promise.resolve(queue.shift())
      : new Promise<unknown>((resolve) => {
          waiter = resolve;
        });
  const until = async (type: string, reason?: string): Promise<Record<string, unknown>> => {
    for (;;) {
      const event = (await next()) as Record<string, unknown>;
      if (event['type'] === type && (!reason || event['reason'] === reason)) return event;
    }
  };
  const send = (value: object) => socket.send(JSON.stringify(value));
  return { socket, opened, closed, until, send };
}
function peer() {
  process.env['OVH_RTC_TEST_KEY'] = 'nonfunctional-test-value';
  const requests: { body: unknown; auth: string | null }[] = [];
  const attached: string[] = [];
  const commands: Record<string, unknown>[] = [];
  const sockets: Bun.ServerWebSocket<undefined>[] = [];
  const waiting = new Map<string, (command: Record<string, unknown>) => void>();
  let rejectHttp = false,
    attachStatus: number | undefined,
    malformed = false;
  let confirmClose = true;
  let final!: () => void;
  const finalized = new Promise<void>((resolve) => {
    final = resolve;
  });
  const server = Bun.serve<undefined>({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request, server) {
      if (request.method === 'POST') {
        requests.push({ body: await request.json(), auth: request.headers.get('authorization') });
        if (rejectHttp) return new Response('private provider error', { status: 400 });
        return Response.json(
          malformed
            ? {}
            : {
                session: {
                  id: 'opaque/session-id',
                  expires_at: Math.floor(Date.now() / 1000) + 60,
                },
                transport: { type: 'webrtc', sdp: 'server-answer' },
              },
          { status: 201 },
        );
      }
      attached.push(new URL(request.url).pathname);
      if (attachStatus) return new Response('unavailable', { status: attachStatus });
      if (server.upgrade(request, { data: undefined })) return;
      return new Response('upgrade', { status: 400 });
    },
    websocket: {
      open(socket) {
        sockets.push(socket);
      },
      message(socket, raw) {
        const command = JSON.parse(String(raw)) as Record<string, unknown>;
        commands.push(command);
        waiting.get(String(command['type']))?.(command);
        if (command['type'] === 'session.commentary.append')
          socket.send(
            JSON.stringify({
              type: 'session.commentary.appended',
              event_id: 'ack',
              client_event_id: command['event_id'],
            }),
          );
        if (command['type'] === 'session.close') {
          if (!confirmClose) {
            socket.close();
            return;
          }
          socket.send(JSON.stringify({ type: 'session.closed', usage: { seconds: 0 } }));
          final();
        }
      },
    },
  });
  cleanup.push(() => {
    void server.stop(true);
  });
  const provider = gptSignaling('OVH_RTC_TEST_KEY', `${server.url}v1/live/sessions`);
  return {
    provider,
    requests,
    attached,
    commands,
    sockets,
    finalized,
    wait(type: string, accepted: (command: Record<string, unknown>) => boolean = () => true) {
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(type);
          reject(new Error('WebRTC peer did not receive expected ' + type));
        }, 3000);
        waiting.set(type, (command) => {
          if (!accepted(command)) return;
          clearTimeout(timer);
          waiting.delete(type);
          resolve(command);
        });
      });
    },
    noCloseAck() {
      confirmClose = false;
    },
    rejectHttp() {
      rejectHttp = true;
    },
    rejectAttach(value: boolean | number = true) {
      attachStatus = value === true ? 503 : value || undefined;
    },
    malformed() {
      malformed = true;
    },
  };
}
const events: LiveSocketEvents = { open() {}, message() {}, error() {}, closed() {} };

test('WebRTC resume-only keeps a valid call and rejects an obsolete or absent token', async () => {
  const rtc = peer();
  const app = start(options(), { webRtc: rtc.provider });
  cleanup.push(() => app.close());
  const base = new URL(app.url);
  const status = async () =>
    ((await (await fetch(new URL('/v1/call', base))).json()) as CallStatus).call;
  const end = async (id: string): Promise<unknown> =>
    (
      await fetch(new URL(`/v1/call/${id}/end`, base), {
        method: 'POST',
        headers: { Origin: base.origin },
      })
    ).json();
  async function connect(resumeToken?: unknown) {
    const client = browser(app.url);
    await client.opened;
    client.send({
      type: 'hello',
      version: 1,
      ...(resumeToken
        ? { resumeToken, capabilities: ['rtc', 'resume-only'] }
        : { newStart: true, capabilities: ['rtc'] }),
    });
    const welcome = await client.until('welcome');
    const { clientGen, providerGen, playbackEpoch } = welcome;
    await client.until('rtc.offer_requested');
    client.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
    await client.until('ready');
    return { client, welcome };
  }

  const first = await connect();
  const original = (await status())!;
  first.client.socket.close();
  await first.client.closed;
  expect(await status()).toMatchObject({ id: original.id, state: 'disconnected' });
  const resumed = await connect(first.welcome['resumeToken']);
  expect(resumed.welcome['resumed']).toBe(true);
  expect(await status()).toMatchObject({ id: original.id, state: 'ready' });
  resumed.client.socket.close();
  await resumed.client.closed;
  expect(await end(original.id)).toEqual({ ended: true });

  await connect();
  const successor = (await status())!;
  expect(successor.id).not.toBe(original.id);
  for (const resumeToken of [resumed.welcome['resumeToken'], undefined]) {
    const late = browser(app.url);
    await late.opened;
    late.send({ type: 'hello', version: 1, capabilities: ['rtc', 'resume-only'], resumeToken });
    expect(await late.until('connection')).toMatchObject({ reason: 'resume_unavailable' });
    await late.closed;
    expect(await status()).toMatchObject({
      id: successor.id,
      conversationId: original.conversationId,
      state: 'ready',
    });
  }
  expect(await end(original.id)).toEqual({ ended: false });
  expect(rtc.requests).toHaveLength(3);
});

test('WebRTC reports its voice and waits for acknowledgment before reporting a reasoning change', async () => {
  const rtc = peer();
  const app = start(options(), { webRtc: rtc.provider });
  cleanup.push(() => app.close());
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const { clientGen, providerGen, playbackEpoch } = await b.until('welcome');
  await b.until('rtc.offer_requested');
  b.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
  await b.until('ready');
  const status = (await (await fetch(new URL('/v1/call', app.url))).json()) as CallStatus;
  expect(status.call?.voice).toEqual({
    adapter: 'gpt-live',
    transport: 'webrtc',
    model: 'gpt-live-1.1',
  });
  expect(rtc.requests).toHaveLength(1);
  const { session } = rtc.requests[0]!.body as { session: Record<string, unknown> };
  expect(session).toMatchObject({
    model: 'gpt-live-1.1',
    delegation: { responses: { model: 'test-backend' } },
  });
  expect(session).not.toHaveProperty('delegation.responses.reasoning');
  expect(session).not.toHaveProperty('wake_policy');

  const settings = new URL('/v1/settings/live?catalog=false', app.url);
  const update = rtc.wait('session.update');
  const saved = fetch(settings, {
    method: 'PUT',
    headers: { Origin: settings.origin },
    body: JSON.stringify({
      adapters: { 'gpt-live': { configVersion: 1, values: { responsesModel: 'gpt-6.2-sol' } } },
    }),
  });
  const request = await update;
  expect(request['session']).toEqual({
    delegation: { type: 'responses', responses: { model: 'gpt-6.2-sol' } },
  });
  const pending = (await (await fetch(settings)).json()) as LiveSettings;
  expect(pending.call).toMatchObject({ status: 'pending', model: 'gpt-6.2-sol' });
  expect(pending.callReasoning?.model).toBe('test-backend');
  rtc.sockets[0]!.send(
    JSON.stringify({ type: 'session.updated', client_event_id: request['event_id'] }),
  );
  const confirmed = (await (await saved).json()) as LiveSettings;
  expect(confirmed.call).toMatchObject({ status: 'applied', model: 'gpt-6.2-sol' });
  expect(confirmed.callReasoning?.model).toBe('gpt-6.2-sol');
  expect(rtc.requests).toHaveLength(1);
});

test('GPT-Live WebRTC uses sideband captions for one title through the text connection', async () => {
  const rtc = peer();
  const config = options(
    '',
    `config_version=1
[profile]
prompt="Fixture voice profile"
language="de"
conversation_title_model="text"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="test-backend"
transport="webrtc"
[profile.dispatcher]
adapter="openai-compatible"
api="chat-completions"
base_url="http://127.0.0.1:1/v1"
model="fixture-title"
context_window_tokens=4096
input_cost_per_token=0
output_cost_per_token=0
`,
  );
  const bodies: string[] = [];
  const app = start(config, {
    webRtc: rtc.provider,
    textModelHttp: (_url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected model JSON');
      bodies.push(init.body);
      return Promise.resolve(
        Response.json({
          id: 'title-fixture',
          model: 'fixture-title',
          created: 1,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Papier für die Druckerei' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 5, total_tokens: 45 },
        }),
      );
    },
  });
  const title = Promise.withResolvers<string>();
  const off = app.store.subscribe((event) => {
    if (event.type === 'conversation.title') title.resolve(event.sessionId);
  });
  try {
    const b = browser(app.url);
    await b.opened;
    b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
    const { clientGen, providerGen, playbackEpoch } = (await b.until(
      'welcome',
    )) as unknown as AudioWelcome;
    await b.until('rtc.offer_requested');
    b.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
    await b.until('ready');
    rtc.sockets[0]!.send(
      JSON.stringify({
        type: 'session.input_transcript.delta',
        event_id: 'text',
        delta: 'Die Druckerei sucht neues Papier.',
      }),
    );
    rtc.sockets[0]!.send(
      JSON.stringify({
        type: 'session.output_transcript.delta',
        event_id: 'answer',
        delta: 'Ich empfehle Recyclingpapier.',
      }),
    );
    expect(bodies).toHaveLength(0);
    b.send({ type: 'finish' });
    await b.closed;
    const owningSession = parseId('ses', await title.promise);
    expect(
      app.store.conversations.get(
        app.store.session(owningSession).folder,
        conversationId(owningSession),
      ).title,
    ).toBe('Papier für die Druckerei');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('Die Druckerei sucht neues Papier.');
    expect(rtc.requests).toHaveLength(1);
  } finally {
    off();
    app.close();
  }
});

for (const language of ['de-DE', null]) {
  test(`WebRTC startup sends only the configured language instruction (${language ?? 'provider default'})`, async () => {
    const rtc = peer();
    const runtime = start(
      options(
        '',
        `config_version=1
[profile]
prompt="Server instructions"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="test-backend"
transport="webrtc"
`,
      ),
      { webRtc: rtc.provider },
    );
    cleanup.push(() => runtime.close());
    const settings = new URL('/v1/settings/live?catalog=false', runtime.url);
    const saved = await fetch(settings, {
      method: 'PUT',
      headers: { Origin: settings.origin },
      body: JSON.stringify({ scope: 'global', language }),
    });
    expect(saved.status).toBe(200);
    const call = browser(runtime.url);
    await call.opened;
    call.send({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] });
    const { clientGen, providerGen, playbackEpoch } = await call.until('welcome');
    await call.until('rtc.offer_requested');
    call.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
    await call.until('ready');
    const { session } = rtc.requests[0]!.body as { session: { instructions: string } };
    if (language) expect(session.instructions).toContain('Speak in the language "de-DE".');
    else expect(session.instructions).not.toContain('Speak in the language');
    expect(session).not.toHaveProperty('voice');
    expect(session).not.toHaveProperty('language');
  });
}

test('WebRTC posts bounded startup instructions when a rule is oversized', async () => {
  const p = peer();
  const config = options();
  const rules = 'Read the project rule before touching the requested workspace.\n'.repeat(2000);
  expect(liveInstructionSize('gpt-live', rules)).toBeGreaterThan(16384);
  writeFileSync(join(config.home, 'AGENTS.md'), rules);
  const app = start(config, { webRtc: p.provider });
  cleanup.push(() => app.close());
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const welcome = (await b.until('welcome')) as unknown as AudioWelcome;
  await b.until('rtc.offer_requested');
  const expected = '[Instruction source 1]\n' + rules + '\n[End of startup instructions]';
  const append = 'session.instructions.append';
  const packets = () => p.commands.filter((value) => value['type'] === append);
  const count = splitForAppend(expected, (part) => part).length;
  // Browser readiness and peer receipt travel over separate sockets.
  const received = p.wait(append, () => packets().length === count);
  b.send({
    type: 'webrtc_offer',
    sdp: offer,
    clientGen: welcome.clientGen,
    providerGen: welcome.providerGen,
    playbackEpoch: welcome.playbackEpoch,
  });
  await Promise.all([b.until('ready'), received]);
  const { instructions, delegation } = (
    p.requests[0]!.body as {
      session: { instructions: string; delegation: { responses: { tools: { name: string }[] } } };
    }
  ).session;
  expect(liveInstructionSize('gpt-live', instructions)).toBeLessThanOrEqual(16384);
  expect(instructions).toContain('Wait for [End of startup instructions]');
  expect(delegation.responses.tools.map(({ name }) => name)).not.toContain(
    'read_live_instructions',
  );
  expect(packets()).toHaveLength(count);
  expect(
    packets()
      .map((value) => value['content'])
      .join(''),
  ).toBe(expected);
  p.sockets[0]!.send(
    JSON.stringify({
      type: 'session.instructions.appended',
      event_id: 'accepted-first-instruction',
      client_event_id: packets()[0]!['event_id'],
    }),
  );
  p.sockets[0]!.send(
    JSON.stringify({
      type: 'session.input_transcript.delta',
      event_id: 'after-instructions',
      delta: 'test',
    }),
  );
  await b.until('transcript');
  const phases = app.store.events(0).filter((event) => event.type === 'live.rtc.startup');
  expect(phases.slice(-3)).toMatchObject([
    { data: { phase: 'instructions_appending', parts: count } },
    { data: { phase: 'instructions_sent', parts: count } },
    { data: { phase: 'instructions_acknowledged' } },
  ]);
});

for (const delegation of ['responses', 'client'] as const) {
  for (const lines of [6500, 15500]) {
    test(`WebRTC starts with ${lines} rule lines and ${delegation} delegation`, async () => {
      const p = peer();
      const config = options();
      if (delegation === 'client') {
        const path = join(config.home, 'config.toml');
        const settings = readFileSync(path, 'utf8');
        writeFileSync(
          path,
          settings.replace('responsesModel = "test-backend"', 'delegation = "client"'),
        );
      }
      const rules =
        'RULE_A\n' +
        'Use the established workflow for this workspace.\n'.repeat(lines) +
        '\nENDMARKER';
      writeFileSync(join(config.home, 'AGENTS.md'), rules);
      const app = start(config, { webRtc: p.provider });
      cleanup.push(() => app.close());
      const b = browser(app.url);
      await b.opened;
      b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
      const { clientGen, providerGen, playbackEpoch } = (await b.until(
        'welcome',
      )) as unknown as AudioWelcome;
      await b.until('rtc.offer_requested');
      const useReader = delegation === 'responses' || lines === 15500;
      const continuation = `[Instruction source 1]\n${rules}\n[End of startup instructions]`;
      const appends = () =>
        p.commands.filter((frame) => frame['type'] === 'session.instructions.append');
      const received = useReader
        ? undefined
        : p.wait('session.instructions.append', () =>
            appends()
              .map((part) => part['content'])
              .join('')
              .endsWith('[End of startup instructions]'),
          );
      b.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
      await Promise.all([b.until('ready'), received]);
      expect(p.requests).toHaveLength(1);
      const { session } = p.requests[0]!.body as {
        session: {
          instructions: string;
          delegation: { type: string; responses?: { tools: { name: string }[] } };
        };
      };
      const reader = 'read_live_instructions';
      expect(session.delegation.type).toBe(delegation);
      expect(session.instructions.includes(reader)).toBe(useReader);
      if (useReader) {
        expect(appends()).toEqual([]);
        if (delegation === 'responses')
          expect(session.delegation.responses?.tools.map(({ name }) => name)).toContain(reader);
        let offset: number | null = 0;
        const chunks: string[] = [];
        while (offset !== null) {
          const result = outcome(await app.tools.invoke(reader, { source: 1, offset })).result as {
            text: string;
            nextOffset: number | null;
          };
          chunks.push(result.text);
          offset = result.nextOffset;
        }
        expect(chunks.join('')).toBe(rules);
      } else {
        expect(
          appends()
            .map((part) => part['content'])
            .join(''),
        ).toBe(continuation);
      }
      expect(app.store.events(0).filter((event) => event.type === 'provider.retry')).toEqual([]);
      b.send({ type: 'finish' });
      await b.closed;
    });
  }
}

test('real signaling sends the answer before sideband readiness and keeps SDP out of logs', async () => {
  const p = peer();
  const config = options();
  const app = start({ ...config, hearingCaptureSeconds: 120 }, { webRtc: p.provider });
  cleanup.push(() => app.close());
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const welcome = (await b.until('welcome')) as unknown as AudioWelcome;
  expect(welcome.transport).toBe('webrtc');
  expect(welcome.hearingCapture).toBe(true);
  await b.until('rtc.offer_requested');
  expect(p.requests).toHaveLength(0);
  const generations = {
    clientGen: welcome.clientGen,
    providerGen: welcome.providerGen,
    playbackEpoch: welcome.playbackEpoch,
  };
  b.send({ type: 'webrtc_offer', ...generations, sdp: offer });
  expect((await b.until('connection', 'webrtc_answer'))['sdp']).toBe('server-answer');
  await b.until('ready');
  const { session: providerSession } = p.requests[0]!.body as { session: { instructions: string } };
  expect(providerSession.instructions).toContain('Server instructions');
  expect(providerSession.instructions).not.toContain('Wait until the caller has finished speaking');
  expect(providerSession).not.toHaveProperty('wake_policy');
  expect(providerSession).not.toHaveProperty('turn_detection');
  expect(p.attached).toEqual(['/v1/live/sessions/opaque%2Fsession-id/attach']);
  expect(p.requests).toHaveLength(1);
  expect(p.requests[0]).toMatchObject({
    auth: 'Bearer nonfunctional-test-value',
    body: {
      session: {
        model: 'gpt-live-1.1',
        audio: { output: { voice: 'nuri' } },
        client: {
          data_channel: {
            allowed_client_events: [],
            allowed_server_events: [
              { type: 'session.input_transcript.delta' },
              { type: 'session.output_transcript.delta' },
            ],
          },
        },
      },
      transport: { type: 'webrtc', sdp: offer },
    },
  });
  p.sockets[0]!.send(JSON.stringify({ type: 'session.output_audio.delta', delta: '6APoAw==' }));
  p.sockets[0]!.send(
    JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'text', delta: 'question' }),
  );
  await b.until('transcript');
  p.sockets[0]!.send(
    JSON.stringify({ type: 'session.output_transcript.delta', event_id: 'answer', delta: 'reply' }),
  );
  await b.until('transcript');
  b.send({ type: 'media_output', ...generations, time: 0, playing: true });
  b.send({ type: 'media_output', ...generations, time: 1000, playing: false });
  const log = JSON.stringify(app.store.events(0));
  for (const secret of [
    'synthetic-offer-password',
    'server-answer',
    'opaque/session-id',
    'nonfunctional-test-value',
    '6APoAw==',
  ])
    expect(log).not.toContain(secret);
  expect(app.store.events(0).some((e) => e.type === 'playback.received')).toBe(true);
  b.send({
    type: 'hearing_pcm',
    ...generations,
    timeMs: Date.now(),
    rate: 48000,
    frame: 128,
    pcm: 'ACA=',
  });
  b.send({ type: 'finish' });
  await b.closed;
  await p.finalized;
  const events = app.store.events(0);
  expect(events.filter((event) => event.type === 'playback.media_output')).toMatchObject([
    { data: { playing: true } },
    { data: { playing: false } },
  ]);
  const session = events.find((event) => event.type === 'session.created')!.sessionId;
  const directory = join(config.cwd, 'export');
  exportHearingCapture(config.home, session, directory, { sessionId: session });
  expect(readFileSync(join(directory, 'webrtc-track-48000.s16le'))).toEqual(Buffer.from([0, 32]));
  expect(readFileSync(join(directory, 'audio.jsonl'), 'utf8')).not.toContain('relay-');
  expect(app.store.conversations.history(session).at(-1)).toMatchObject({
    role: 'assistant',
    text: 'reply',
    hearing: 'uncertain',
  });
  expect(p.commands.map((e) => e['type'])).toEqual(['session.close']);
});
test('voice-only quickstart sends no tools in the WebRTC provider payload', async () => {
  const config = options('', 'config_version=1');
  const profile = join(config.home, 'profiles/voice-only');
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, 'profile.toml'),
    readFileSync(join(import.meta.dir, '../../examples/voice-only/profile.toml')),
  );
  const p = peer();
  const app = start({ ...config, profile: 'voice-only' }, { webRtc: p.provider });
  cleanup.push(() => app.close());
  expect(new URL(app.url).hostname).toBe('127.0.0.1');
  expect(app.config.values.profile.agents).toBeUndefined();
  expect(app.tools.definitions()).toEqual([]);
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const welcome = await b.until('welcome');
  expect(welcome['transport']).toBe('webrtc');
  expect(welcome['hearingCapture']).toBeUndefined();
  await b.until('rtc.offer_requested');
  b.send({
    type: 'webrtc_offer',
    clientGen: welcome['clientGen'],
    providerGen: welcome['providerGen'],
    playbackEpoch: welcome['playbackEpoch'],
    sdp: offer,
  });
  await b.until('connection', 'webrtc_answer');
  expect(p.requests).toHaveLength(1);
  const { session } = p.requests[0]!.body as {
    session: { delegation: { responses: { tools?: unknown } } };
  };
  expect(session.delegation.responses).not.toHaveProperty('tools');
  b.send({ type: 'finish' });
  await b.closed;
  await p.finalized;
});

test('fresh example profile signals over WebRTC and one profile line selects WebSocket', async () => {
  const config = effectiveConfig([{ name: 'example', value: Bun.TOML.parse(example) }], false);
  expect(configuredLive(config.values)).toBeInstanceOf(GptWebRtc);
  expect(config.values.profile.idle?.policy).toBe('active');
  expect(config.values.profile.live.adapters?.['gpt-live']?.maxSessionSeconds).toBeUndefined();
  expect(config.values.profile.idle?.safetyCloseAfterSeconds).toBe(600);
  expect(config.values.profile.idle?.standbyAfterSeconds).toBe(5);
  const p = peer();
  const profile =
    example.replace(
      'agent_task_instructions = "',
      'agent_task_instructions = "Read back the project name. ',
    ) + '\n[profile.agents.worker]\nbackend="scripted"\n';
  const app = start(options('', profile), {
    webRtc: p.provider,
    agents: {
      backends: new Map([
        [
          'scripted',
          ({ id }) => ({ backend: new FakeAgent(id), connect: () => Promise.resolve() }),
        ],
      ]),
    },
  });
  cleanup.push(() => app.close());
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const w = await b.until('welcome');
  expect(w['transport']).toBe('webrtc');
  await b.until('rtc.offer_requested');
  b.send({
    type: 'webrtc_offer',
    clientGen: w['clientGen'],
    providerGen: w['providerGen'],
    playbackEpoch: w['playbackEpoch'],
    sdp: offer,
  });
  await b.until('connection', 'webrtc_answer');
  await b.until('ready');
  const { session } = p.requests[0]!.body as { session: { instructions: string } };
  expect(session).not.toHaveProperty('idle_timeout_s');
  expect(session.instructions).toContain('Sprich natürliches Deutsch');
  expect(session.instructions).toContain('canSteer für genau diese Aufgabe true');
  expect(session.instructions).toContain('Read back the project name.');
  expect(session.instructions).toContain('Speak in the language "de-DE".');
  expect(session.instructions).not.toContain('„Mhm“ oder „Alles klar“');
  expect(session.instructions).not.toContain('Wait until the caller has finished speaking');
  const sessionId = app.store.events(0)[0]!.sessionId;
  const taskId = parseId('task', 'task_' + '1'.repeat(26));
  app.store.putRecord({
    id: taskId,
    sessionId,
    conversationId: conversationId(sessionId),
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Run tests',
      output: 'Done',
      finishedAt: '2026-12-10T12:00:00.000Z',
    },
  });
  const reply = p.wait('response.item.create');
  const event = (value: object) =>
    p.sockets[0]!.send(
      JSON.stringify({ type: 'response.event', delegation_id: 'status', event: value }),
    );
  event({ type: 'response.created', response: { id: 'status' } });
  event({
    type: 'response.output_item.done',
    response_id: 'status',
    item: {
      type: 'function_call',
      call_id: 'status',
      name: 'status',
      arguments: JSON.stringify(statusArgs(taskId)),
    },
  });
  event({ type: 'response.completed', response: { id: 'status' } });
  const item = (await reply)['item'] as { output: string };
  const { external } = JSON.parse(item.output) as { external: { text: string } };
  expect(JSON.parse(external.text) as object).toMatchObject({
    status: 'succeeded',
    result: { taskId, state: 'completed', canSteer: false },
  });
  b.send({ type: 'finish' });
  await b.closed;
  await p.finalized;
  const second = example.replace('transport = "webrtc"', 'transport = "websocket"');
  const explicit = effectiveConfig([{ name: 'example', value: Bun.TOML.parse(second) }], false);
  expect(configuredLive(explicit.values)).toBeInstanceOf(GptLive);
  const implicit = effectiveConfig(
    [{ name: 'example', value: Bun.TOML.parse(example.replace('transport = "webrtc"', '')) }],
    false,
  );
  expect(configuredLive(implicit.values)).toBeInstanceOf(GptWebRtc);
});
test('profile transport defaults to WebRTC and an explicit WebSocket selection is preserved', () => {
  const config = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          server: { host: '127.0.0.1', port: 7878 },
          profile: {
            strings: {},
            live: { adapter: 'gpt-live', adapters: { 'gpt-live': { responsesModel: 'test' } } },
            prompt: 'prompt',
          },
        },
      },
    ],
    false,
  ).values;
  const primary = configuredLive(config);
  expect(primary).toBeInstanceOf(GptWebRtc);
  primary.close();
  const websocket = effectiveConfig(
    [
      {
        name: 'profile',
        value: {
          config_version: 1,
          profile: {
            ...config.profile,
            live: {
              adapter: 'gpt-live',
              adapters: { 'gpt-live': { responsesModel: 'test', transport: 'websocket' } },
            },
          },
        },
      },
    ],
    false,
  );
  expect(websocket.values.profile.live.adapters?.['gpt-live']?.transport).toBe('websocket');
  expect(websocket.origins['profile.live.adapters.gpt-live.transport']).toBe('profile');
  expect(configuredLive(websocket.values)).toBeInstanceOf(GptLive);
  const rtc = configuredLive({
    ...config,
    profile: {
      ...config.profile,
      live: {
        adapter: 'gpt-live',
        adapters: { 'gpt-live': { responsesModel: 'test', transport: 'webrtc' } },
      },
    },
  });
  expect(rtc).toBeInstanceOf(GptWebRtc);
  rtc.close();
  expect(() =>
    configuredLive({
      ...config,
      profile: {
        ...config.profile,
        live: {
          adapter: 'gpt-live',
          adapters: { 'gpt-live': { responsesModel: 'test', transport: 'webrtc' } },
        },
        idle: { standbyAfterSeconds: 4 },
      },
    }),
  ).toThrow('timeout');
  expect(() =>
    configuredLive({
      ...config,
      profile: {
        ...config.profile,
        live: {
          adapter: 'gpt-live',
          adapters: { 'gpt-live': { responsesModel: 'test', transport: 'unknown' } },
        },
      },
    }),
  ).toThrow('Invalid adapter setting: transport');
});
test('unclaimed, stale and duplicate offers cannot create extra provider sessions', async () => {
  const p = peer();
  const app = start(options(), { webRtc: p.provider });
  cleanup.push(() => app.close());
  const unclaimed = browser(app.url);
  await unclaimed.opened;
  const early = {
    type: 'webrtc_offer',
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 0,
    sdp: offer,
  };
  for (let i = 0; i < 3; i++) unclaimed.send(early);
  expect((await unclaimed.until('connection'))['reason']).toBe('invalid_audio_control');
  await unclaimed.closed;
  expect(p.requests).toHaveLength(0);
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const w = await b.until('welcome');
  await b.until('rtc.offer_requested');
  const g = {
    clientGen: w['clientGen'],
    providerGen: w['providerGen'],
    playbackEpoch: w['playbackEpoch'],
  };
  b.send({ type: 'webrtc_offer', ...g, providerGen: 0, sdp: offer });
  b.send({ type: 'webrtc_offer', ...g, sdp: offer });
  await b.until('connection', 'webrtc_answer');
  await b.until('ready');
  p.sockets[0]!.send(
    JSON.stringify({ type: 'session.input_transcript.delta', delta: 'Recent speech' }),
  );
  await b.until('transcript');
  b.send({ type: 'webrtc_offer', ...g, sdp: offer });
  b.send({ type: 'webrtc_offer', ...g, sdp: offer });
  b.send({ type: 'webrtc_offer', ...g, sdp: offer });
  await b.closed;
  expect(p.requests).toHaveLength(1);
  const resumed = browser(app.url);
  await resumed.opened;
  resumed.send({
    type: 'hello',
    version: 1,
    capabilities: ['rtc'],
    resumeToken: w['resumeToken'],
  });
  const welcome = await resumed.until('welcome');
  expect(welcome).toMatchObject({ resumed: true, clientGen: 2, providerGen: 2 });
  await resumed.until('rtc.offer_requested');
  resumed.send({
    type: 'webrtc_offer',
    clientGen: welcome['clientGen'],
    providerGen: welcome['providerGen'],
    playbackEpoch: welcome['playbackEpoch'],
    sdp: offer,
  });
  await resumed.until('connection', 'webrtc_answer');
  expect(p.requests).toHaveLength(2);
});
test.each([false, true])(
  'resume-only negotiates fresh RTC for the same call after reload/provider hangup: %s',
  async (reload) => {
    const p = peer();
    const app = start(options(), { webRtc: p.provider });
    cleanup.push(() => app.close());
    const first = browser(app.url);
    await first.opened;
    first.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
    const original = await first.until('welcome');
    await first.until('rtc.offer_requested');
    first.send({
      type: 'webrtc_offer',
      clientGen: original['clientGen'],
      providerGen: original['providerGen'],
      playbackEpoch: original['playbackEpoch'],
      sdp: offer,
    });
    await first.until('connection', 'webrtc_answer');
    await first.until('ready');
    const callStatus = async () =>
      ((await (await fetch(app.url + 'v1/call')).json()) as CallStatus).call;
    const call = (await callStatus())!;
    if (reload) first.send({ type: 'leaving' });
    first.socket.close();
    await first.closed;
    if (reload) {
      const ended = Promise.withResolvers<void>();
      const off = app.store.subscribe(({ type }) => {
        if (type === 'live.closed') ended.resolve();
      });
      cleanup.push(off);
      p.sockets[0]!.send(JSON.stringify({ type: 'session.closed', reason: 'remote_hangup' }));
      await ended.promise;
      expect(await callStatus()).toMatchObject({ id: call.id, state: 'disconnected' });
      expect((await callStatus())!.reloadRemainingMs).toBeGreaterThan(0);
      expect(p.requests).toHaveLength(1);
    }
    const resumed = browser(app.url);
    await resumed.opened;
    resumed.send({
      type: 'hello',
      version: 1,
      capabilities: ['rtc', 'resume-only'],
      resumeToken: original['resumeToken'],
    });
    const welcome = await resumed.until('welcome');
    expect(welcome).toMatchObject({ resumed: true, clientGen: 2, providerGen: 2 });
    const requested = await resumed.until('rtc.offer_requested');
    expect(requested['providerGen']).toBe(welcome['providerGen']);
    resumed.send({
      type: 'webrtc_offer',
      clientGen: welcome['clientGen'],
      providerGen: welcome['providerGen'],
      playbackEpoch: welcome['playbackEpoch'],
      sdp: offer,
    });
    await resumed.until('connection', 'webrtc_answer');
    await resumed.until('ready');
    expect(await callStatus()).toMatchObject({
      id: call.id,
      conversationId: call.conversationId,
      state: 'ready',
    });
    expect(p.requests).toHaveLength(2);
    expect(app.store.events(0).filter(({ type }) => type === 'call.started')).toHaveLength(1);
  },
);

test('lease takeover requests fresh media and closes the old provider within renewal limits', async () => {
  const p = peer();
  const app = start(options(), { webRtc: p.provider });
  cleanup.push(() => app.close());
  const first = browser(app.url);
  await first.opened;
  first.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const w = await first.until('welcome');
  await first.until('rtc.offer_requested');
  first.send({
    type: 'webrtc_offer',
    clientGen: w['clientGen'],
    providerGen: w['providerGen'],
    playbackEpoch: w['playbackEpoch'],
    sdp: offer,
  });
  await first.until('connection', 'webrtc_answer');
  const second = browser(app.url);
  await second.opened;
  second.send({ type: 'hello', version: 1, capabilities: ['rtc'] });
  expect((await first.until('connection'))['reason']).toBe('taken_over');
  await first.closed;
  await second.until('welcome');
  const requested = await second.until('rtc.offer_requested');
  expect(requested['providerGen']).toBe(Number(w['providerGen']) + 1);
  expect(p.requests).toHaveLength(1);
  await p.finalized;
}, 8000);
test('HTTP errors, missing credentials and malformed answers reveal no provider body', () => {
  const p = peer();
  p.rejectHttp();
  expect(p.provider.create(webRtcSession(input), offer)).rejects.toThrow(
    'WebRTC session creation rejected',
  );
  delete process.env['OVH_RTC_TEST_KEY'];
  expect(p.provider.create(webRtcSession(input), offer)).rejects.toThrow('missing');
  const malformed = peer();
  malformed.malformed();
  expect(malformed.provider.create(webRtcSession(input), offer)).rejects.toThrow(
    'Invalid WebRTC session response',
  );
});
test('SDP permits only one audio section and the expected data channel before spending', async () => {
  const p = peer();
  const invalid = (await Bun.file('tests/fixtures/rtc-offers.json').json()) as string[];
  for (const sdp of invalid)
    expect(p.provider.create(webRtcSession(input), sdp)).rejects.toThrow(
      'Invalid WebRTC audio offer',
    );
  expect(p.requests).toHaveLength(0);
});
test('failed initial attachment can retry only to close the same server session', async () => {
  const p = peer();
  const session = await p.provider.create(webRtcSession(input), offer);
  p.rejectAttach();
  expect(session.attach(events)).rejects.toThrow('attachment failed');
  p.rejectAttach(false);
  await session.close();
  await p.finalized;
  expect(p.requests).toHaveLength(1);
  expect(p.attached).toHaveLength(2);
});

test('a 404 sideband handshake ends the attachment instead of retrying an expired session', async () => {
  const p = peer();
  const live = new GptWebRtc(
    p.provider,
    {
      after() {
        throw new Error('Rejected attachment cannot schedule a retry');
      },
    },
    {
      hash: (text) => text,
    },
  );
  const errors: string[] = [];
  live.subscribe((event) => {
    if (event.type === 'error') errors.push(event.code);
  });
  live.connect(input);
  p.rejectAttach(404);
  const failure: unknown = await live.negotiate(offer).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(LiveConnectionRejected);
  expect(errors).toEqual(['provider_rejected']);
  expect(p.requests).toHaveLength(1);
  expect(p.attached).toHaveLength(1);
  live.close();
});

test('WebRTC uses the existing tool dispatcher during standby and acknowledgments remain acceptance only', async () => {
  const p = peer();
  const opts = options();
  writeFileSync(join(opts.cwd, 'example.txt'), 'sideband result');
  const app = start(opts, { webRtc: p.provider });
  cleanup.push(() => app.close());
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const w = await b.until('welcome');
  await b.until('rtc.offer_requested');
  b.send({
    type: 'webrtc_offer',
    clientGen: w['clientGen'],
    providerGen: w['providerGen'],
    playbackEpoch: w['playbackEpoch'],
    sdp: offer,
  });
  await b.until('connection', 'webrtc_answer');
  await b.until('ready');
  const send = (value: object) => p.sockets[0]!.send(JSON.stringify(value));
  send({ type: 'session.paused', event_id: 'paused' });
  await b.until('paused');
  const result = p.wait('response.item.create');
  const continued = p.wait('response.create');
  send({
    type: 'response.event',
    event_id: 'created',
    delegation_id: 'd',
    event: { type: 'response.created', response: { id: 'r' } },
  });
  const call = {
    type: 'response.event',
    event_id: 'call',
    delegation_id: 'd',
    event: {
      type: 'response.output_item.done',
      response_id: 'r',
      item: {
        type: 'function_call',
        call_id: 'c',
        name: 'read',
        arguments: JSON.stringify({ path: 'example.txt', offset: 0, limit: 64 }),
      },
    },
  };
  send(call);
  send(call);
  send({
    type: 'response.event',
    event_id: 'completed',
    delegation_id: 'd',
    event: { type: 'response.completed', response: { id: 'r' } },
  });
  const item = (await result)['item'] as { output: string };
  await continued;
  const external = (JSON.parse(item.output) as { external: { text: string } }).external;
  expect(JSON.parse(external.text) as object).toMatchObject({
    status: 'succeeded',
    result: { text: 'sideband result' },
  });
  const id = app.store.events(0)[0]!.sessionId;
  expect(app.store.calls(id)).toHaveLength(1);
  expect(app.store.events(0).some((event) => event.type === 'external.input')).toBe(true);
  app.live.inject(
    externalEnvelope(app.store, id, {
      source: 'test',
      kind: 'notice',
      id: 'notice',
      time: new Date().toISOString(),
      text: 'Message',
    }),
    'spoken',
  );
  expect(await b.until('injectAck')).toMatchObject({ type: 'injectAck', mode: 'spoken' });
  expect(app.store.events(0).some((event) => event.type === 'live.resumed')).toBe(false);
  expect(
    app.store.events(0).some((event) => JSON.stringify(event.data).includes('"status":"heard"')),
  ).toBe(false);
  b.send({ type: 'finish' });
  await b.closed;
  await p.finalized;
});

test('WebRTC reconnects with a slow tool and an approval still pending', async () => {
  const p = peer();
  const launch = options(
    '[profile.tools]\nenabled=["write","slow_tool"]\nlive_progress_ms=50\nlive_wait_ms=150\n[profile.approvals]\nmode="ask"',
  );
  const app = start(launch, {
    webRtc: p.provider,
  });
  cleanup.push(() => app.close());
  const release = Promise.withResolvers<string>();
  app.tools.register(definition('slow_tool', 'Slow tool', {}), () => release.promise);
  const b = browser(app.url);
  await b.opened;
  b.send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
  const welcome = await b.until('welcome');
  await b.until('rtc.offer_requested');
  b.send({
    type: 'webrtc_offer',
    clientGen: welcome['clientGen'],
    providerGen: welcome['providerGen'],
    playbackEpoch: welcome['playbackEpoch'],
    sdp: offer,
  });
  await b.until('connection', 'webrtc_answer');
  await b.until('ready');
  p.sockets[0]!.send(
    JSON.stringify({ type: 'session.input_transcript.delta', delta: 'Recent speech' }),
  );
  await b.until('transcript');
  expect(p.requests[0]?.body).not.toHaveProperty('session.delegation.acknowledgement_delay_ms');
  const progress = p.wait('session.commentary.append');
  const pending = p.wait('response.item.create');
  const continued = p.wait('response.create');
  const event = (event: object, delegationId = 'slow-delegation') =>
    p.sockets[0]!.send(
      JSON.stringify({ type: 'response.event', delegation_id: delegationId, event }),
    );
  event({
    type: 'response.output_item.done',
    response_id: 'slow-response',
    item: { type: 'function_call', call_id: 'slow', name: 'slow_tool', arguments: '{}' },
  });
  event({ type: 'response.completed', response: { id: 'slow-response' } });
  expect(await progress).toMatchObject({
    delegation_id: null,
    content: 'I am still waiting for a tool to finish.',
  });
  const item = (await pending)['item'] as { call_id: string; output: string };
  expect(item.call_id).toBe('slow');
  expect(item.output).toContain('pending');
  await continued;
  event({ type: 'response.created', response: { id: 'continuation' } });
  event({ type: 'response.completed', response: { id: 'continuation' } });
  const approvalOutput = p.wait('response.item.create');
  event(
    {
      type: 'response.output_item.done',
      response_id: 'write-response',
      item: {
        type: 'function_call',
        call_id: 'write',
        name: 'write',
        arguments: JSON.stringify({ path: 'marker.txt', text: 'Approved after reconnect' }),
      },
    },
    'write-delegation',
  );
  event({ type: 'response.completed', response: { id: 'write-response' } }, 'write-delegation');
  expect(JSON.stringify(await approvalOutput)).toContain('approval_required');
  const approval = app.inputs.list().find((input) => input.kind === 'permission')!;
  const sessionId = app.store.events(0)[0]!.sessionId;
  expect(app.store.record(approval.requestId)?.state).toBe('open');

  const approvalNotice = p.wait('session.commentary.append', (command) =>
    String(command['content']).includes(approval.requestId),
  );
  p.sockets[0]!.send(JSON.stringify({ type: 'session.closed', reason: 'transport_closed' }));
  const generations = await b.until('connection', 'provider_generation');
  expect(generations['providerGen']).toBe(2);
  await b.until('rtc.offer_requested');
  b.send({
    type: 'webrtc_offer',
    clientGen: welcome['clientGen'],
    providerGen: generations['providerGen'],
    playbackEpoch: generations['playbackEpoch'],
    sdp: offer,
  });
  await b.until('connection', 'webrtc_answer');
  expect(await b.until('ready')).toMatchObject({ providerGen: 2 });
  expect(p.requests).toHaveLength(2);
  expect(app.store.record(approval.requestId)?.state).toBe('open');
  expect(app.inputs.list()).toContainEqual(approval);
  expect(app.store.calls(sessionId).map((call) => call.state)).toContain('running');

  await approvalNotice;
  for (const playing of [true, false]) {
    b.send({
      type: 'media_output',
      clientGen: welcome['clientGen'],
      providerGen: generations['providerGen'],
      playbackEpoch: generations['playbackEpoch'],
      playing,
      time: Date.now(),
    });
  }
  const result = p.wait('session.commentary.append', (command) =>
    String(command['content']).includes('sideband slow result'),
  );
  release.resolve('sideband slow result');
  expect((await result)['content']).toContain('sideband slow result');
  const answer = await fetch(app.url + 'v1/requests/answer', {
    method: 'POST',
    headers: { Origin: new URL(app.url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: approval.requestId, outcome: 'answered', optionId: 'allow' }),
  });
  expect(answer.status).toBe(200);
  expect(readFileSync(join(launch.cwd, 'marker.txt'), 'utf8')).toBe('Approved after reconnect');
  expect(app.store.record(approval.requestId)?.state).toBe('resolved');
  expect(
    p.commands.filter(
      (command) =>
        command['type'] === 'session.commentary.append' &&
        String(command['content']).includes('sideband slow result'),
    ),
  ).toHaveLength(1);
  b.send({ type: 'finish' });
  await b.closed;
  expect(p.requests).toHaveLength(2);
  expect(app.store.events(0).filter((event) => event.type === 'provider.retry')).toHaveLength(1);
});

test('close-only retries report unconfirmed finalization when the provider never acknowledges closure', async () => {
  const p = peer();
  const session = await p.provider.create(webRtcSession(input), offer);
  p.noCloseAck();
  expect(session.close()).rejects.toThrow('finalization unconfirmed');
  expect(p.requests).toHaveLength(1);
  expect(p.attached).toHaveLength(2);
});

test('the local call-end endpoint closes the attached WebRTC provider session', async () => {
  const rtc = peer();
  const runtime = start(options(), { webRtc: rtc.provider });
  cleanup.push(() => runtime.close());
  const call = browser(runtime.url);
  await call.opened;
  call.send({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] });
  const { clientGen, providerGen, playbackEpoch } = await call.until('welcome');
  await call.until('rtc.offer_requested');
  call.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
  await call.until('ready');

  const closed = rtc.wait('session.close');
  const response = await fetch(new URL('/v1/call/end', runtime.url), { method: 'POST' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ended: true });
  await closed;
  await rtc.finalized;
  await call.closed;
  expect(rtc.requests).toHaveLength(1);
  expect(rtc.attached).toHaveLength(1);
});

test('WebRTC provider expiry closes the call, even after speech, and rejects automatic resume', async () => {
  const rtc = peer();
  const runtime = start(options(), { webRtc: rtc.provider });
  cleanup.push(() => runtime.close());
  const call = browser(runtime.url);
  await call.opened;
  call.send({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] });
  const welcome = await call.until('welcome');
  await call.until('rtc.offer_requested');
  const { clientGen, providerGen, playbackEpoch, resumeToken } = welcome;
  call.send({ type: 'webrtc_offer', clientGen, providerGen, playbackEpoch, sdp: offer });
  await call.until('ready');
  rtc.sockets[0]!.send(JSON.stringify({ type: 'session.input_transcript.delta', delta: 'Hello' }));
  await call.until('transcript');
  rtc.sockets[0]!.send(
    JSON.stringify({
      type: 'session.usage.updated',
      usage: { seconds: 115 },
      limits: { session: { remaining_seconds: 24 } },
    }),
  );
  expect(await call.until('connection', 'provider_expiring')).toHaveProperty(
    'message',
    expect.any(String),
  );
  rtc.sockets[0]!.send(JSON.stringify({ type: 'session.closed', reason: 'expired' }));
  await call.until('connection', 'provider_expired');
  await call.closed;

  const stale = browser(runtime.url);
  await stale.opened;
  stale.send({ type: 'hello', version: 1, capabilities: ['rtc'], resumeToken });
  await stale.until('connection', 'provider_expired');
  await stale.closed;
  expect(rtc.requests).toHaveLength(1);
});
