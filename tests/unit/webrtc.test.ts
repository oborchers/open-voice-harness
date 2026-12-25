import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { GptWebRtc, gptLiveCapabilities, webRtcSession } from '@ovh/live';
import { externalEnvelope, profileText, parseAudioControl } from '@ovh/core';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveConnect, LiveEvent, LiveSocketEvents, WebRtcProvider } from '@ovh/core/contracts';
import { harness } from './helpers';
import { virtualTime } from './time';

const input: LiveConnect = {
  providerGen: 1,
  instructions: profileText('Server prompt'),
  history: [],
  model: 'gpt-live-1.1',
  voice: 'nuri',
  options: { backendModel: 'test-backend' },
};
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function fixture(options?: ConstructorParameters<typeof GptWebRtc>[4]) {
  const time = virtualTime();
  const peers: { events: LiveSocketEvents; sent: object[]; closes: number }[] = [];
  const requests: { input: object; offer: string }[] = [];
  let rejectCreate = false,
    rejectAttach: Error | undefined,
    closed = 0;
  let createWait: Promise<void> = Promise.resolve();
  let attachWait: Promise<void> = Promise.resolve();
  const provider: WebRtcProvider = {
    async create(input, offer, _signal, authorized) {
      requests.push({ input, offer });
      authorized?.();
      await createWait;
      if (rejectCreate) throw new Error('test create failure');
      return {
        answer: 'answer',
        expiresAt: 12345,
        async attach(events) {
          await attachWait;
          if (rejectAttach) throw rejectAttach;
          const peer = { events, sent: [] as object[], closes: 0 };
          peers.push(peer);
          return {
            send(data) {
              peer.sent.push(JSON.parse(data) as object);
              return true;
            },
            close() {
              peer.closes++;
            },
          };
        },
        close() {
          closed++;
          return Promise.resolve();
        },
      };
    },
  };
  const live = new GptWebRtc(
    provider,
    time.scheduler,
    { hash: (text) => createHash('sha256').update(text).digest('hex') },
    undefined,
    options,
  );
  const events: LiveEvent[] = [];
  live.subscribe((e) => events.push(e));
  const receive = (event: object, peer = peers.at(-1)!) =>
    peer.events.message(JSON.stringify(event));
  const start = async () => {
    live.connect(input);
    await live.negotiate('offer');
  };
  return {
    live,
    time,
    events,
    requests,
    peers,
    receive,
    start,
    failCreate() {
      rejectCreate = true;
    },
    failAttach(error = new Error('test attach failure')) {
      rejectAttach = error;
    },
    waitCreate(p: Promise<void>) {
      createWait = p;
    },
    waitAttach(p: Promise<void>) {
      attachWait = p;
    },
    get closed() {
      return closed;
    },
  };
}
function envelope() {
  const { store } = harness();
  const id = store.resume('/test').id;
  const result = externalEnvelope(store, id, {
    source: 'test',
    kind: 'result',
    id: 'notice',
    time: '2026-12-11T12:00:00Z',
    text: 'result',
  });
  store.close();
  return result;
}
function call(s: ReturnType<typeof fixture>) {
  s.receive({
    type: 'response.event',
    event_id: 'created',
    delegation_id: 'd',
    event: { type: 'response.created', response: { id: 'r' } },
  });
  s.receive({
    type: 'response.event',
    event_id: 'call',
    delegation_id: 'd',
    event: {
      type: 'response.output_item.done',
      response_id: 'r',
      item: { type: 'function_call', call_id: 'c', name: 'read', arguments: '{}' },
    },
  });
  s.receive({
    type: 'response.event',
    event_id: 'complete',
    delegation_id: 'd',
    event: { type: 'response.completed', response: { id: 'r' } },
  });
  return s.events.find((event) => event.type === 'toolRequested')!.callId;
}

test('WebRTC exposes the configured context limit or the adapter default', () => {
  expect(fixture().live.capabilities.contextLimit).toBe(128000);
  expect(fixture({ contextLimit: 16000 }).live.capabilities.contextLimit).toBe(16000);
});

test('WebRTC requests an offer per generation and becomes ready only after server attach', async () => {
  const s = fixture();
  expect(s.live.power('standby')).toBe(false);
  expect(s.live.negotiate('unsolicited')).rejects.toThrow('unavailable');
  s.live.connect(input);
  expect(s.events).toEqual([{ type: 'rtc.offer_requested', providerGen: 1 }]);
  expect(s.requests).toHaveLength(0);
  expect(s.live.sendAudio()).toBe(false);
  expect(() => s.live.inject(profileText('x'), 'silent')).toThrow('disconnected');
  let attached!: () => void;
  s.waitAttach(
    new Promise<void>((resolve) => {
      attached = resolve;
    }),
  );
  const answers: string[] = [];
  const pending = s.live.negotiate('offer', (answer) => answers.push(answer));
  await settle();
  expect(answers).toEqual(['answer']);
  expect(s.events).toContainEqual({
    type: 'rtc.startup',
    phase: 'provider_authorized',
    providerGen: 1,
  });
  expect(s.events.some((e) => e.type === 'ready')).toBe(false);
  expect(s.live.negotiate('duplicate')).rejects.toThrow('unavailable');
  attached();
  expect(await pending).toBe('answer');
  expect(s.events.at(-1)).toMatchObject({ type: 'ready', expiresAt: 12345 });
  expect(s.peers[0]!.sent).toEqual([]);
  expect(s.live.power('standby')).toBe(true);
  expect(s.live.power('wake')).toBe(false);
  s.receive({ type: 'session.started', event_id: 'started', session: {} });
  expect(s.events.filter((e) => e.type === 'ready')).toHaveLength(1);
  expect(s.events.at(-1)).toEqual({
    type: 'rtc.startup',
    phase: 'session_started',
    providerGen: 1,
  });
  s.live.connect({ ...input, providerGen: 2 });
  expect(s.events.at(-1)).toEqual({ type: 'rtc.offer_requested', providerGen: 2 });
  s.live.close();
});
test('WebRTC standby accepts a tool result without claiming message wake or device delivery', async () => {
  const s = fixture();
  await s.start();
  const callId = call(s);
  s.receive({ type: 'session.paused', event_id: 'paused' });
  expect(s.events.at(-1)).toMatchObject({ type: 'paused', observation: 'observed' });
  s.live.submitToolResult(callId, envelope());
  expect(s.peers[0]!.sent.map((e) => (e as { type: string }).type)).toEqual([
    'response.item.create',
    'response.create',
  ]);
  s.live.inject(envelope(), 'spoken');
  expect(JSON.stringify(s.peers[0]!.sent)).toContain('external');
  s.receive({ type: 'session.commentary.appended', client_event_id: 'inject_1', event_id: 'ack' });
  expect(s.events.at(-1)).toMatchObject({ type: 'injectAck' });
  expect(s.events.some((e) => e.type === 'resumed')).toBe(false);
  s.receive({ type: 'session.resumed', event_id: 'resume' });
  expect(s.events.at(-1)).toMatchObject({ type: 'resumed' });
  expect(gptLiveCapabilities.idleCapabilities).toMatchObject({
    messageWake: 'unverified',
    initializationSeconds: 15,
    standby: 'supported',
    speechWake: 'supported',
  });
  s.live.close();
});
test('repeated sideband reattachment deduplicates replay and delivers a held tool result once', async () => {
  const s = fixture();
  await s.start();
  const callId = call(s);
  const old = s.peers[0]!;
  s.receive({ type: 'session.input_transcript.delta', event_id: 'transcript', delta: 'first' });
  s.receive({ type: 'session.input_transcript.delta', delta: 'before loss' });
  old.events.closed();
  old.events.error();
  expect(s.live.power('standby')).toBe(false);
  expect(() => s.live.inject(profileText('x'), 'silent')).toThrow('disconnected');
  s.live.submitToolResult(callId, envelope(), 0);
  s.live.submitToolResult(callId, envelope());
  expect(old.sent).toEqual([]);
  s.time.advance(249);
  await settle();
  expect(s.peers).toHaveLength(1);
  s.time.advance(1);
  await settle();
  expect(s.peers).toHaveLength(2);
  expect(s.requests).toHaveLength(1);
  call(s);
  s.receive({ type: 'session.input_transcript.delta', event_id: 'transcript', delta: 'first' });
  s.receive({ type: 'session.output_audio.delta', delta: '6APoAw==' });
  s.receive({ type: 'session.input_transcript.delta', delta: 'before loss' });
  s.receive({ type: 'session.input_transcript.delta', event_id: 'fresh', delta: 'new' });
  s.receive({ type: 'session.paused', event_id: 'standby' });
  s.receive({ type: 'session.resumed', event_id: 'woken' });
  expect(s.events.filter((e) => e.type === 'toolRequested')).toHaveLength(1);
  expect(s.events.filter((e) => e.type === 'transcript').map((e) => e.text)).toEqual([
    'first',
    'before loss',
    'new',
  ]);
  expect(s.events.filter((e) => e.type === 'audio')).toHaveLength(0);
  expect(s.peers[1]!.sent).toHaveLength(2);
  s.live.submitToolResult(callId, envelope());
  expect(s.peers[1]!.sent).toHaveLength(2);
  old.events.message('{');
  expect(s.events.some((e) => e.type === 'error')).toBe(false);
  s.peers[1]!.events.closed();
  expect(s.events.some((e) => e.type === 'rtc.close_requested')).toBe(false);
  s.time.advance(250);
  await settle();
  expect(s.peers).toHaveLength(3);
  expect(s.requests).toHaveLength(1);
  call(s);
  expect(s.events.filter((e) => e.type === 'toolRequested')).toHaveLength(1);
  s.live.close();
});
test('sideband can keep retrying while the media session survives, then finalize on close', async () => {
  const s = fixture();
  await s.start();
  s.receive({ type: 'session.paused', event_id: 'paused' });
  s.failAttach();
  s.peers[0]!.events.error();
  for (const delay of [250, 500, 1000, 2000, 4000, 8000, 16000, 30000]) {
    s.time.advance(delay);
    await settle();
  }
  expect(s.requests).toHaveLength(1);
  expect(s.events.some((e) => e.type === 'rtc.close_requested')).toBe(false);
  expect(s.closed).toBe(0);
  s.live.close();
  expect(s.closed).toBe(1);
  expect(s.events.at(-1)).toMatchObject({ type: 'closed' });
  expect(s.time.pending).toBe(0);
});
test('a definitive reattachment rejection stops retries against the existing session', async () => {
  const s = fixture();
  await s.start();
  s.failAttach(new LiveConnectionRejected('Session gone'));
  s.peers[0]!.events.closed();
  s.time.advance(250);
  await settle();
  expect(s.events.at(-1)).toMatchObject({ type: 'error', code: 'provider_rejected' });
  expect(s.time.pending).toBe(0);
  s.live.close();
});
test('a late offer can arrive, create failures surface, and sideband failure preserves the SDP answer', async () => {
  const late = fixture();
  late.live.connect(input);
  late.time.advance(60000);
  expect(late.events).toEqual([{ type: 'rtc.offer_requested', providerGen: 1 }]);
  expect(await late.live.negotiate('offer')).toBe('answer');
  late.live.close();
  const create = fixture();
  create.failCreate();
  create.live.connect(input);
  expect(create.live.negotiate('offer')).rejects.toThrow('test create failure');
  const attach = fixture();
  attach.failAttach();
  attach.live.connect(input);
  expect(await attach.live.negotiate('offer')).toBe('answer');
  expect(attach.closed).toBe(0);
  expect(attach.events.at(-1)?.type).toBe('rtc.disconnected');
  attach.live.close();
});
test('late creations and attachments cannot replace a closed generation', async () => {
  const s = fixture();
  let finish!: () => void;
  s.waitCreate(
    new Promise<void>((r) => {
      finish = r;
    }),
  );
  s.live.connect(input);
  const late = s.live.negotiate('offer');
  s.live.close();
  finish();
  expect(late).rejects.toThrow('Stale');
  expect(s.closed).toBe(1);
  const t = fixture();
  let attached!: () => void;
  t.waitAttach(
    new Promise<void>((r) => {
      attached = r;
    }),
  );
  t.live.connect(input);
  const pending = t.live.negotiate('offer');
  await settle();
  t.live.close();
  attached();
  expect(pending).rejects.toThrow('Stale');
  expect(t.peers[0]!.closes).toBe(1);
});
test('session creation retains profile authority and exposes no frontend command capability', () => {
  const session = webRtcSession({
    ...input,
    history: [{ role: 'user', text: 'Old request' }],
    historyBoundary: profileText('Wait for a new request.'),
    options: { ...input.options, wakeThreshold: 0 },
    idle: { policy: 'auto', standbyAfterSeconds: 5, closeAfterSeconds: 60 },
  }) as {
    idle_timeout_s?: number;
    client: object;
    audio: object;
    wake_policy: object;
    instructions: string;
  };
  expect(session).toMatchObject({
    instructions: expect.stringContaining('Server prompt') as string,
    input: [
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Old request' }] },
      {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: 'Wait for a new request.' }],
      },
    ],
    idle_timeout_s: 5,
    audio: { output: { voice: 'nuri' } },
    wake_policy: { type: 'speech', vad_threshold: 0 },
    client: { data_channel: { allowed_client_events: [] } },
  });
  expect(
    webRtcSession({ ...input, idle: { policy: 'auto', standbyAfterSeconds: 5 } }),
  ).toMatchObject({ idle_timeout_s: 5, wake_policy: { type: 'speech' } });
  expect(
    webRtcSession({ ...input, idle: { policy: 'auto', standbyAfterSeconds: 5 } }),
  ).not.toHaveProperty('wake_policy.vad_threshold');
  expect(webRtcSession(input)).not.toHaveProperty('wake_policy');
  expect(
    webRtcSession({ ...input, options: { ...input.options, wakeThreshold: 1 } }),
  ).toHaveProperty('wake_policy.vad_threshold', 1);
  expect(webRtcSession(input)).not.toHaveProperty('idle_timeout_s');
  expect(webRtcSession({ ...input, idle: { policy: 'active' } })).not.toHaveProperty(
    'idle_timeout_s',
  );
  for (const seconds of [4, 61, 5.5])
    expect(() => webRtcSession({ ...input, idle: { standbyAfterSeconds: seconds } })).toThrow(
      'timeout',
    );
  expect(() =>
    webRtcSession({ ...input, idle: { standbyAfterSeconds: 10, closeAfterSeconds: 10 } }),
  ).toThrow('below');
  expect(
    parseAudioControl({
      type: 'webrtc_offer',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 0,
      sdp: 'offer',
    }),
  ).toMatchObject({ sdp: 'offer' });
  expect(
    parseAudioControl({
      type: 'media_output',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 0,
      playing: false,
      time: 12,
    }),
  ).toMatchObject({ playing: false });
});

test('a delayed reattachment failure cannot close the next provider generation', async () => {
  const s = fixture();
  await s.start();
  let finish!: () => void;
  s.waitAttach(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  s.peers[0]!.events.closed();
  s.time.advance(5000);
  await settle();
  s.live.connect({ ...input, providerGen: 2 });
  finish();
  await settle();
  expect(s.events.at(-1)).toEqual({ type: 'rtc.offer_requested', providerGen: 2 });
  expect(await s.live.negotiate('next offer')).toBe('answer');
  expect(s.events.at(-1)).toMatchObject({ type: 'ready', providerGen: 2 });
  s.live.close();
});

test('reattachment replay window preserves fresh ID-less tools and acknowledgments, then all fresh events', async () => {
  const s = fixture();
  await s.start();
  const transcript = { type: 'session.input_transcript.delta', delta: 'repeatable words' };
  s.receive(transcript);
  s.peers[0]!.events.closed();
  s.time.advance(5000);
  await settle();
  s.receive(transcript);
  expect(s.events.filter((e) => e.type === 'transcript')).toHaveLength(1);
  s.receive({
    type: 'response.event',
    delegation_id: 'new',
    event: { type: 'response.created', response: { id: 'fresh-response' } },
  });
  s.receive({
    type: 'response.event',
    delegation_id: 'new',
    event: {
      type: 'response.output_item.done',
      response_id: 'fresh-response',
      item: { type: 'function_call', call_id: 'fresh-call', name: 'read', arguments: '{}' },
    },
  });
  s.receive({
    type: 'response.event',
    delegation_id: 'new',
    event: { type: 'response.completed', response: { id: 'fresh-response' } },
  });
  expect(s.events.filter((e) => e.type === 'toolRequested')).toHaveLength(1);
  s.live.inject(profileText('fresh message'), 'spoken');
  s.receive({ type: 'session.commentary.appended', client_event_id: 'inject_1' });
  expect(s.events.at(-1)).toMatchObject({ type: 'injectAck' });
  s.receive({ type: 'session.output_audio.delta', delta: 'AQACAA==' });
  expect(s.events.filter((e) => e.type === 'outputActivity')).toHaveLength(0);
  s.time.advance(3000);
  s.receive(transcript);
  s.receive({ type: 'session.output_audio.delta', delta: 'AQACAA==' });
  expect(s.events.filter((e) => e.type === 'transcript')).toHaveLength(2);
  expect(s.events.filter((e) => e.type === 'outputActivity')).toHaveLength(1);
  s.live.close();
  expect(s.time.pending).toBe(0);
});
test('invalid standby configuration fails before offer requests or HTTP creation', () => {
  const s = fixture();
  expect(() => s.live.connect({ ...input, idle: { standbyAfterSeconds: 4 } })).toThrow('timeout');
  expect(s.events).toEqual([]);
  expect(s.requests).toEqual([]);
  expect(s.time.pending).toBe(0);
});
