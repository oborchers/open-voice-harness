import {
  countAppendTokens,
  fitsAppend,
  gptAppendTokens,
  preloadTokenizer,
  splitForAppend,
} from '../../packages/live/src/gpt-injection';
import { resolvedLive } from '../live/configured-adapter';
import { expect, test } from 'bun:test';
import { GptLive, FakeLive, gptLiveCapabilities } from '@ovh/live';
import type {
  LiveAdapter,
  LiveConnect,
  LiveEvent,
  LiveSocketEvents,
  AudioPacket,
  HistoryItem,
} from '@ovh/core/contracts';
import { effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
const fakeConfig = () =>
  effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { virtualTime } from './time';
import { harness } from './helpers';

const input: LiveConnect = {
  instructions: profileText('Profile prompt'),
  history: [],
  providerGen: 1,
  model: 'gpt-live-1.1',
  voice: 'nuri',
  options: { backendModel: 'test-backend' },
};
const packet: AudioPacket = {
  header: {
    version: 1,
    clientGen: 1,
    providerGen: 1,
    playbackEpoch: 0,
    segment: 0,
    position: 0,
    sampleRate: 24000,
    samples: 2,
  },
  samples: new Int16Array([-1234, 2345]),
};
function scripted() {
  const connections: { events: LiveSocketEvents; sent: object[]; closes: number }[] = [];
  let backpressure = false;
  let throwSend = false;
  const live = new GptLive({
    open(events) {
      const connection = { events, sent: [] as object[], closes: 0 };
      connections.push(connection);
      return {
        send(data) {
          if (throwSend) {
            throwSend = false;
            throw new Error('test send failure');
          }
          if (backpressure) return false;
          connection.sent.push(JSON.parse(data) as object);
          return true;
        },
        close() {
          connection.closes++;
        },
      };
    },
  });
  const events: LiveEvent[] = [];
  live.subscribe((event) => events.push(event));
  const receive = (value: object) => connections.at(-1)!.events.message(JSON.stringify(value));
  const start = (overrides?: Partial<LiveConnect>) => {
    live.connect({ ...input, ...overrides });
    connections.at(-1)!.events.open();
    receive({ type: 'session.started', session: { expires_at: 12345 } });
  };
  return {
    live,
    events,
    connections,
    receive,
    start,
    failSend() {
      throwSend = true;
    },
    congest() {
      backpressure = true;
    },
  };
}
for (const [format, bytes, decoded, wire] of [
  [
    'pcm24',
    '4\u00124\u00124\u00124\u00124\u00124\u0012',
    0x1234,
    { type: 'audio/pcm', rate: 24000 },
  ],
  ['pcm16', '4\u00124\u00124\u00124\u0012', 0x1234, { type: 'audio/pcm', rate: 16000 }],
  ['pcmu', '\u00ad\u00ad', 4604, { type: 'audio/pcmu', rate: 8000 }],
  ['pcma', '\u0087\u0087', 4736, { type: 'audio/pcma', rate: 8000 }],
] as const) {
  test(`GPT-Live ${format} converts audio on both sides of the WebSocket`, () => {
    const t = scripted();
    t.start({ options: { ...input.options, audioFormat: format }, voice: 'voice_fixture' });
    const sent = t.connections[0]!.sent;
    expect(sent[0]).toMatchObject({
      session: { audio: { format: wire, output: { voice: { id: 'voice_fixture' } } } },
    });
    for (let i = 0; i < 6; i++)
      expect(t.live.sendAudio({ ...packet, samples: Int16Array.of(0x1234) })).toBe(true);
    const payload = (sent.slice(1) as { audio: string }[]).map(({ audio }) => atob(audio)).join('');
    expect(payload).toBe(bytes);
    t.receive({ type: 'session.output_audio.delta', delta: btoa(bytes) });
    const out = t.events.at(-1);
    expect(out).toMatchObject({ type: 'audio', position: 0 });
    if (out?.type !== 'audio') throw new Error('Missing relay audio');
    expect(atob(out.audio)).toBe(String.fromCharCode(decoded & 255, decoded >> 8).repeat(6));
  });
}
function envelope() {
  const { store } = harness();
  const session = store.resume('/test');
  const value = externalEnvelope(store, session.id, {
    source: 'test',
    kind: 'result',
    id: 'notice',
    time: '2026-12-11T12:00:00Z',
    text: 'result',
  });
  store.close();
  return value;
}
test('append splitting preserves the payload exactly at the packet limit and splits one token above', () => {
  preloadTokenizer();
  const serialize = (text: string) => JSON.stringify({ content: text });
  const base = countAppendTokens(serialize(' a'));
  const atLimit = ' a'.repeat(gptAppendTokens - base + 1);
  const aboveLimit = atLimit + ' a';
  expect(countAppendTokens(serialize(atLimit))).toBe(gptAppendTokens);
  expect(countAppendTokens(serialize(aboveLimit))).toBe(gptAppendTokens + 1);
  expect(splitForAppend(atLimit, serialize)).toEqual([serialize(atLimit)]);
  const packets = splitForAppend(aboveLimit, serialize);
  expect(packets).toHaveLength(2);
  expect(packets.every((packet) => countAppendTokens(packet) <= gptAppendTokens)).toBe(true);
  expect(
    packets.map((packet) => (JSON.parse(packet) as { content: string }).content).join(''),
  ).toBe(aboveLimit);
});

test('append splitting rejects metadata that cannot fit even without text', () => {
  preloadTokenizer();
  const serialize = (text: string) => JSON.stringify({ metadata: '日本語 🎤 '.repeat(450), text });
  for (const text of ['', 'one character']) {
    expect(() => splitForAppend(text, serialize)).toThrow('Append metadata exceeds token limit');
  }
});
test('trusted steering uses the Live instruction event without claiming cancellation', () => {
  const s = scripted();
  expect(s.live.steer(profileText('Stop and listen.'))).toBe(false);
  s.start();
  expect(s.live.steer(profileText('Stop and listen.'))).toBe(true);
  expect(s.connections[0]!.sent.at(-1)).toEqual({
    type: 'session.instructions.append',
    event_id: 'steer_2',
    delegation_id: null,
    content: 'Stop and listen.',
  });
  const sent = s.connections[0]!.sent;
  const before = sent.length;
  const instruction = profileText('漢字😀'.repeat(500));
  expect(s.live.steer(instruction)).toBe(true);
  const parts = sent.slice(before) as { content: string }[];
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every(({ content }) => fitsAppend(content))).toBe(true);
  expect(parts.map(({ content }) => content).join('')).toBe(instruction);
  expect(gptLiveCapabilities.cancel).toBe('unsupported');
  s.live.close();
});
test('steering records real socket acceptance and preserves supplied transcript identifiers', () => {
  const s = scripted();
  s.start();
  s.receive({
    type: 'session.output_transcript.delta',
    delta: 'answer',
    event_id: 'provider-event',
    response_id: 'answer-1',
  });
  expect(s.events.at(-1)).toMatchObject({
    type: 'transcript',
    providerEventId: 'provider-event',
    responseId: 'answer-1',
  });
  s.receive({
    type: 'session.input_transcript.delta',
    delta: 'Question',
    event_id: 'input-event',
    start_ms: 1600,
    end_ms: 3400,
  });
  expect(s.events.at(-1)).toEqual({
    type: 'transcript',
    providerGen: 1,
    role: 'user',
    text: 'Question',
    providerEventId: 'input-event',
    providerTiming: { startMs: 1600, endMs: 3400 },
  });
  const context = { interruptionId: 'stop-1', responseId: 'answer-1' };
  expect(s.live.steer(profileText('Stop.'), context)).toBe(true);
  expect(s.events.at(-1)).toMatchObject({
    type: 'steerResult',
    ...context,
    eventId: 'steer_1',
    bytes: 5,
    transportResult: 'accepted',
    providerAcceptance: 'unknown',
  });
  s.congest();
  expect(s.live.steer(profileText('Stop.'), context)).toBe(false);
  expect(s.events.at(-1)).toMatchObject({
    type: 'steerResult',
    ...context,
    eventId: 'steer_2',
    transportResult: 'rejected',
    providerAcceptance: 'unknown',
  });
  s.live.close();
});
test('a thrown instruction send is recorded as rejected without a success claim', () => {
  const s = scripted();
  s.start();
  s.failSend();
  expect(s.live.steer(profileText('Stop.'), { interruptionId: 'stop-1', responseId: null })).toBe(
    false,
  );
  expect(s.events.at(-1)).toMatchObject({
    type: 'steerResult',
    interruptionId: 'stop-1',
    responseId: null,
    transportResult: 'rejected',
  });
  s.live.close();
});
for (const ending of ['assistant', 'user'] as const) {
  test(`End then Start restores ${ending}-ended history without requesting speech`, () => {
    const time = virtualTime();
    const { store } = harness(undefined, time.clock);
    const id = store.resume('/test').id;
    const script = scripted();
    const profile = fakeConfig().values.profile;
    let tokenSequence = 0;
    const relay = new VoiceRelay({
      store,
      sessionId: id,
      live: script.live,
      lease: new LastClient(),
      profile,
      resolved: resolvedLive(profile),
      input: () => input,
      scheduler: time.scheduler,
      digest: { hash: (text) => text },
      token: () => `test-token-${++tokenSequence}`,
    });
    const begin = () => {
      const link = { send: () => true, close() {} };
      relay.attach(link);
      relay.receive(link, JSON.stringify({ type: 'hello', version: 1, newStart: true }));
      const socket = script.connections.at(-1)!;
      socket.events.open();
      script.receive({ type: 'session.started', session: {} });
      return { link, socket };
    };
    const history: HistoryItem[] = [
      { role: 'user', text: 'I feel well.' },
      { role: 'assistant', text: 'Glad to hear it.' },
      ...(ending === 'user' ? [{ role: 'user' as const, text: 'What is happening now?' }] : []),
    ];
    try {
      const first = begin();
      for (const item of history)
        script.receive({
          type:
            item.role === 'user'
              ? 'session.input_transcript.delta'
              : 'session.output_transcript.delta',
          delta: item.text,
        });
      relay.receive(first.link, JSON.stringify({ type: 'finish' }));
      const observed = script.events.length;
      const restarted = begin();
      const start = restarted.socket.sent[0] as {
        session: {
          input: { type: string; role: string; content: { type: string; text: string }[] }[];
        };
      };
      const messages = start.session.input;
      expect(messages.map((item) => item.role)).toEqual([
        'developer',
        ...history.map((item) => item.role),
        'developer',
      ]);
      expect(messages.at(-1)).toEqual({
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: profile.strings['history_boundary']! }],
      });
      expect(messages.at(-1)!.content[0]!.text).toContain(
        'The state brief above remains current and authoritative for tasks, requests and messages.',
      );
      expect(messages.at(-1)!.content[0]!.text).toContain(
        'Earlier assistant responses may not have been fully heard.',
      );
      expect(messages[2]).toMatchObject({
        role: 'assistant',
        content: [{ text: 'Glad to hear it.' }],
      });
      expect(restarted.socket.sent).toHaveLength(1);
      expect(
        script.events
          .slice(observed)
          .filter((event) => ['audio', 'transcript'].includes(event.type)),
      ).toEqual([]);
      relay.receive(restarted.link, JSON.stringify({ type: 'finish' }));
    } finally {
      relay.close();
      store.close();
    }
  });
}
for (const kind of ['fake', 'gpt-live']) {
  test(`shared LiveAdapter port contract: ${kind} waits for ready and fences audio`, () => {
    const script = scripted();
    const live: LiveAdapter = kind === 'fake' ? new FakeLive() : script.live;
    const events: LiveEvent[] = [];
    const stop = live.subscribe((event) => events.push(event));
    expect(live.sendAudio(packet)).toBe(false);
    live.connect(input);
    if (kind === 'gpt-live') {
      expect(live.sendAudio(packet)).toBe(false);
      script.connections[0]!.events.open();
      script.receive({ type: 'session.started', session: {} });
    }
    expect(events[0]?.type).toBe('ready');
    expect(live.sendAudio(packet)).toBe(true);
    expect(live.sendAudio({ ...packet, header: { ...packet.header, providerGen: 0 } })).toBe(false);
    live.inject(profileText('trusted context'), 'silent');
    const count = script.connections[0]?.sent.length;
    live.cancelResponse();
    expect(script.connections[0]?.sent.length).toBe(count);
    live.reportPlayed({
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 0,
      segment: 0,
      received: 2,
      rendered: 2,
      discarded: 0,
      missing: 0,
      concealed: 0,
      state: 'running',
      status: 'uncertain',
    });
    stop();
    live.close();
    expect(live.sendAudio(packet)).toBe(false);
  });
}
test('GPT-Live preserves startup roles and separates state context from speech history', () => {
  const s = scripted();
  s.live.connect({
    ...input,
    stateBrief: profileText('state brief'),
    backendInstructions: profileText('backend instructions'),
    history: [
      { role: 'user', text: 'a' },
      { role: 'assistant', text: 'b' },
    ],
    tools: [
      {
        name: 'sample',
        description: 'sample tool',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
  });
  s.connections[0]!.events.open();
  const start = s.connections[0]!.sent[0] as { session: { input: object[]; delegation: object } };
  expect(start.session.input).toEqual([
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'state brief' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'b' }] },
  ]);
  expect(JSON.stringify(start.session.delegation)).toContain('backend instructions');
  expect(() =>
    s.live.connect({ instructions: input.instructions, providerGen: 1, history: [] }),
  ).toThrow('required');
  s.live.connect({
    ...input,
    history: Array.from({ length: 300 }, (_, i) => ({ role: 'user', text: `message ${i}` })),
  });
  s.connections.at(-1)!.events.open();
  const restored = s.connections.at(-1)!.sent[0] as {
    session: { input: { content: { text: string }[] }[] };
  };
  expect(restored.session.input).toHaveLength(300);
  expect(restored.session.input[0]!.content[0]!.text).toBe('message 0');
  expect(restored.session.input.at(-1)!.content[0]!.text).toBe('message 299');
  s.live.close();
});
test('empty startup history adds no resumption boundary', () => {
  const s = scripted();
  s.live.connect({ ...input, historyBoundary: profileText('Wait for new input.') });
  s.connections[0]!.events.open();
  expect(s.connections[0]!.sent[0]).toMatchObject({ session: { input: [] } });
  s.live.close();
});
test('audio and transcript observations retain uncertainty, reject malformed audio and stale sockets', () => {
  const s = scripted();
  s.start();
  const old = s.connections[0]!;
  s.receive({ type: 'session.output_audio.delta', delta: 'AQACAA==' });
  s.receive({ type: 'session.output_audio.delta', delta: 'AwAEAA==' });
  expect(
    s.events.filter((e) => e.type === 'audio').map((e) => [e.position, e.segment, e.attribution]),
  ).toEqual([
    [0, 0, 'unknown'],
    [2, 1, 'unknown'],
  ]);
  s.receive({ type: 'session.input_transcript.delta', delta: 'question' });
  s.receive({ type: 'session.output_transcript.delta', delta: 'answer' });
  expect(s.events.filter((e) => e.type === 'transcript').map((e) => e.role)).toEqual([
    'user',
    'assistant',
  ]);
  for (const delta of ['', 'AQ==', '!']) s.receive({ type: 'session.output_audio.delta', delta });
  old.events.message('{');
  expect(s.events.filter((e) => e.type === 'error')).toHaveLength(4);
  s.live.connect({ ...input, providerGen: 2 });
  const count = s.events.length;
  old.events.message(JSON.stringify({ type: 'session.started' }));
  old.events.closed();
  old.events.error();
  old.events.open();
  expect(s.events).toHaveLength(count);
  s.live.close();
});
test('a local stop leaves GPT-Live WebSocket transcript fragments uncertain', () => {
  const script = scripted();
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const id = store.resume('/test').id;
  const profile = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          profile: {
            live: {
              adapter: 'gpt-live',
              adapters: { 'gpt-live': { transport: 'websocket', responsesModel: 'test-backend' } },
            },
          },
        },
      },
    ],
    false,
  ).values.profile;
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live: script.live,
    lease: new LastClient(),
    profile,
    resolved: resolvedLive(profile),
    input: () => input,
    scheduler: time.scheduler,
    digest: { hash: (text) => text },
    token: () => 'test-token',
  });
  const link = { send: () => true, close() {} };
  const send = (control: object) => relay.receive(link, JSON.stringify(control));
  const fragment = (eventId: string, delta: string, startMs: number, endMs: number) =>
    script.receive({
      type: 'session.output_transcript.delta',
      event_id: eventId,
      delta,
      start_ms: startMs,
      end_ms: endMs,
    });
  try {
    relay.attach(link);
    send({ type: 'hello', version: 1, newStart: true });
    script.connections[0]!.events.open();
    script.receive({ type: 'session.started', session: {} });
    fragment('first', 'The answer', 0, 100);
    script.receive({ type: 'session.output_audio.delta', delta: 'ANAA0A==' });
    const { clientGen, providerGen, playbackEpoch } = store.session(id);
    send({
      type: 'clear',
      clientGen,
      providerGen,
      playbackEpoch: playbackEpoch + 1,
      rendered: 0,
      discarded: 2,
      reason: 'manual',
    });
    expect(store.session(id).playbackEpoch).toBe(playbackEpoch + 1);
    fragment('late', ' continues.', 100, 200);
    expect(store.conversations.history(id)).toMatchObject([
      { role: 'assistant', text: 'The answer', hearing: 'uncertain' },
      { role: 'assistant', text: ' continues.', hearing: 'uncertain' },
    ]);
  } finally {
    relay.close();
    store.close();
  }
});
test('injections acknowledge acceptance only, no command is invented for playback or cancel', () => {
  const s = scripted();
  const value = envelope();
  expect(() => s.live.inject(value, 'spoken')).toThrow('disconnected');
  expect(() => s.live.submitToolResult('call', value)).toThrow('disconnected');
  s.start();
  s.live.inject(value, 'spoken');
  s.live.inject(profileText('context'), 'silent');
  s.receive({ type: 'session.commentary.appended', client_event_id: 'inject_1' });
  s.receive({ type: 'session.thinking.appended', client_event_id: 'inject_2' });
  s.receive({ type: 'session.commentary.appended', client_event_id: 'inject_1' });
  expect(s.events.filter((e) => e.type === 'injectAck')).toHaveLength(2);
  expect(() => s.live.inject(profileText('x'.repeat(501)), 'silent')).not.toThrow();
  const sent = s.connections[0]!.sent.length;
  s.live.cancelResponse();
  expect(s.connections[0]!.sent).toHaveLength(sent);
  expect(gptLiveCapabilities.cancel).toBe('unsupported');
  expect(gptLiveCapabilities.outputSpan).toBe('unknown');
  expect(gptLiveCapabilities.idleCapabilities).toMatchObject({
    standby: 'unverified',
    speechWake: 'unverified',
    messageWake: 'unverified',
    restoration: 'history',
  });
  expect(s.events.some((event) => JSON.stringify(event).includes('heard'))).toBe(false);
  s.live.close();
});
test('Responses deduplicates call IDs and waits for every result and completion before continuing', () => {
  const s = scripted();
  s.start();
  const event = (event: object, delegation_id = 'delegation') =>
    s.receive({ type: 'response.event', delegation_id, event });
  event({ type: 'response.created', response: { id: 'response-a' } });
  event({ type: 'response.created', response: { id: 'response-b' } }, 'other');
  const call = (call_id: string) => ({
    type: 'response.output_item.done',
    item: { type: 'function_call', call_id, name: 'sample', arguments: '{}' },
  });
  event(call('fast'));
  event(call('slow'));
  event(call('fast'));
  event({ type: 'ignored' });
  event({ type: 'response.output_item.done', item: { type: 'function_call' } });
  expect(s.events.filter((e) => e.type === 'toolRequested')).toHaveLength(0);
  event({ type: 'response.completed', response: { id: 'response-a' } });
  const calls = s.events.filter((e) => e.type === 'toolRequested');
  expect(calls).toHaveLength(2);
  expect(
    s.events.filter((e) => e.type === 'toolRequested').every((e) => e.responseId === 'response-a'),
  ).toBe(true);
  const value = envelope();
  s.live.submitToolResult('unknown', value);
  s.live.submitToolResult(calls[0]!.callId, value);
  expect(
    s.connections[0]!.sent.filter((e) => 'type' in e && e.type === 'response.create'),
  ).toHaveLength(0);
  s.live.submitToolResult(calls[1]!.callId, value);
  s.live.submitToolResult(calls[1]!.callId, value);
  event({ type: 'response.completed', response: { id: 'response-a' } });
  expect(
    s.connections[0]!.sent.filter((e) => 'type' in e && e.type === 'response.create'),
  ).toHaveLength(1);
  s.live.close();
});
test('a WebSocket without a provider session ID still scopes repeated provider call IDs', () => {
  const s = scripted();
  for (let connection = 0; connection < 2; connection++) {
    s.start({ providerGen: connection + 1 });
    s.receive({
      type: 'response.event',
      delegation_id: 'same-delegation',
      event: {
        type: 'response.output_item.done',
        response_id: 'same-response',
        item: { type: 'function_call', call_id: 'same-call', name: 'read', arguments: '{}' },
      },
    });
    s.receive({
      type: 'response.event',
      delegation_id: 'same-delegation',
      event: { type: 'response.completed', response: { id: 'same-response' } },
    });
  }
  const calls = s.events.filter((event) => event.type === 'toolRequested');
  expect(calls).toHaveLength(2);
  expect(calls[0]!.callId).not.toBe(calls[1]!.callId);
  expect(calls.every(({ callScope }) => callScope === 'gpt-live')).toBe(true);
});
test('send failures stay generic and provider error details are available for the journal', () => {
  const s = scripted();
  s.start();
  s.congest();
  expect(s.live.sendAudio(packet)).toBe(false);
  s.live.inject(profileText('context'), 'silent');
  s.connections[0]!.events.error();
  s.receive({
    type: 'error',
    error: { type: 'server_error', message: 'Provider unavailable', code: 'backend_error' },
  });
  expect(s.events.at(-1)).toMatchObject({
    code: 'provider_error',
    message: 'provider_error',
    providerType: 'server_error',
    providerStatus: 'backend_error',
    providerMessage: 'Provider unavailable',
  });
  expect(s.events.filter((e) => e.type === 'error').map((e) => e.code)).toEqual([
    'transport_error',
    'provider_backpressure',
    'transport_error',
    'provider_error',
  ]);
  s.live.close();
  s.receive({ type: 'session.output_audio.delta', delta: 'AQACAA==' });
  s.receive({ type: 'session.closed', reason: 'expired', usage: { seconds: 12.5 } });
  expect(s.events.at(-1)).toMatchObject({ type: 'usage', seconds: 12.5 });
  const t = scripted();
  t.start();
  t.receive({ type: 'session.closed', reason: 'expired' });
  expect(t.events.at(-1)).toMatchObject({ type: 'closed', reason: 'expired', expiresAt: 12345 });
  const r = scripted();
  r.start();
  r.connections[0]!.events.closed();
  r.live.close();
  expect(r.events.at(-1)).toMatchObject({ type: 'closed', reason: 'transport_closed' });
});

test('optional context usage is an observation and does not fabricate an engine switch', () => {
  const s = scripted();
  s.start();
  s.receive({
    type: 'session.usage.updated',
    usage: { seconds: 32 },
    context_window: { usage_ratio: 0.95 },
  });
  expect(s.events.at(-1)).toEqual({
    type: 'usage',
    providerGen: 1,
    seconds: 32,
    priceVersion: '2026-12-11',
    reporting: 'cumulative',
    estimate: false,
    contextUsageRatio: 0.95,
    contextReading: { source: 'provider-measured', ratio: 0.95, limit: 128000 },
  });
  s.receive({ type: 'session.usage.updated', usage: {} });
  expect(s.events.at(-1)).toEqual({
    type: 'usage',
    providerGen: 1,
    priceVersion: '2026-12-11',
    reporting: 'cumulative',
    estimate: false,
  });
  s.receive({
    type: 'session.usage.updated',
    usage: { seconds: 40 },
    context_window: { usage_ratio: 0.3 },
  });
  expect(s.events.at(-1)).toMatchObject({
    contextReading: { source: 'provider-measured', ratio: 0.3 },
  });
  s.receive({ type: 'session.usage.updated', context_window: { used_tokens: 64000 } });
  expect(s.events.at(-1)).toMatchObject({ contextUsageRatio: 0.5 });
  expect(s.events.at(-1)).not.toHaveProperty('contextReading');
  expect(s.connections).toHaveLength(1);
  expect(s.events.some((event) => event.type === 'rollover')).toBe(false);
  s.live.close();
});

test('tool result generations reject stale submissions on both adapters', () => {
  const script = scripted();
  script.start();
  const before = script.connections[0]!.sent.length;
  script.live.submitToolResult('old', envelope(), 0);
  expect(script.connections[0]!.sent).toHaveLength(before);
  const fake = new FakeLive();
  fake.connect(input);
  fake.submitToolResult('old', envelope(), 0);
  expect(fake.received).toEqual([]);
});

test('adapter exposes pending backend inference to the portable idle policy', () => {
  const s = scripted();
  expect(s.live.immediateWork).toBe(false);
  s.start();
  s.receive({
    type: 'response.event',
    delegation_id: 'd',
    event: { type: 'response.created', response: { id: 'r' } },
  });
  expect(s.live.immediateWork).toBe(true);
  expect(s.live.delegatedWork).toBe(true);
  s.receive({
    type: 'response.event',
    delegation_id: 'd',
    event: { type: 'response.completed', response: { id: 'r' } },
  });
  expect(s.live.immediateWork).toBe(false);
  expect(s.live.delegatedWork).toBe(false);
  s.live.close();
});

test('adapter bounds a provider continuation that never receives response.created', () => {
  const time = virtualTime();
  let wire!: LiveSocketEvents;
  const live = new GptLive(
    {
      open(events) {
        wire = events;
        return { send: () => true, close() {} };
      },
    },
    time.scheduler,
  );
  const observations: LiveEvent[] = [];
  live.subscribe((event) => observations.push(event));
  live.connect({ ...input, idle: { continuationTimeoutSeconds: 2 } });
  wire.open();
  wire.message(JSON.stringify({ type: 'session.started', session: {} }));
  for (const event of [
    { type: 'response.created', response: { id: 'r' } },
    {
      type: 'response.output_item.done',
      response_id: 'r',
      item: { type: 'function_call', call_id: 'c', name: 'test', arguments: '{}' },
    },
    { type: 'response.completed', response: { id: 'r' } },
  ])
    wire.message(JSON.stringify({ type: 'response.event', delegation_id: 'd', event }));
  live.submitToolResult(observations.find((e) => e.type === 'toolRequested')!.callId, envelope());
  expect(live.immediateWork).toBe(true);
  time.advance(2000);
  expect(live.immediateWork).toBe(false);
  expect(observations.at(-1)).toMatchObject({ type: 'error', code: 'continuation_timeout' });
  live.close();
  expect(time.pending).toBe(0);
});

const refusal = {
  type: 'error',
  error: {
    type: 'invalid_request_error',
    message: 'Rate limit reached on tokens per min. Please try again in 2s.',
  },
};
function delegations() {
  const t = scripted();
  t.start();
  const delegate = (id: string) =>
    t.receive({ type: 'session.delegation.created', delegation: { id, target: 'responses' } });
  const response = (delegationId: string, type: string, id: string) =>
    t.receive({
      type: 'response.event',
      delegation_id: delegationId,
      event: { type, response: { id } },
    });
  return { ...t, delegate, response };
}

test('a rate limit refused as a bare error ends its response, so nothing stays working', () => {
  const t = delegations();
  t.delegate('d1');
  t.response('d1', 'response.created', 'r1');
  t.receive({
    type: 'response.event',
    delegation_id: 'd1',
    event: {
      type: 'response.output_item.done',
      response_id: 'r1',
      item: { type: 'function_call', call_id: 'c', name: 'test', arguments: '{}' },
    },
  });
  expect(t.live.delegatedWork).toBe(true);
  t.receive(refusal);
  expect(t.live.delegatedWork).toBe(false);
  expect(t.live.immediateWork).toBe(false);
  t.delegate('d2');
  t.response('d2', 'response.created', 'r2');
  expect(t.live.delegatedWork).toBe(true);
  t.response('d2', 'response.completed', 'r2');
  expect(t.live.delegatedWork).toBe(false);
  // A final event that arrives after all runs none of the refused calls.
  t.response('d1', 'response.completed', 'r1');
  expect(t.live.delegatedWork).toBe(false);
  expect(t.events.filter(({ type }) => type === 'toolRequested')).toEqual([]);
  expect(t.connections[0]!.sent).not.toContainEqual({ type: 'response.create' });
  t.live.close();
});

/** A backend failure as the provider sends it: no identifier and no final event. */
const failure = (message: string) => ({
  type: 'error',
  error: { type: 'invalid_request_error', code: 'invalid_request_error', message },
});
const overloaded = failure('Our servers are currently overloaded. Please try again later.');
const streamsClosed = failure('Responses websocket closed before all active streams completed.');

test.each([
  ['overloaded', [overloaded]],
  ['closed streams', [streamsClosed]],
  ['overloaded then closed streams', [overloaded, streamsClosed]],
  ['unrecognized', [failure('Other')]],
])('an %s failure ends its response and the next delegation runs', (_name, errors) => {
  const t = delegations();
  t.delegate('d1');
  t.response('d1', 'response.created', 'r1');
  for (const error of errors) t.receive(error);
  expect(t.live.delegatedWork).toBe(false);
  expect(t.live.immediateWork).toBe(false);
  expect(t.events.at(-1)).toMatchObject({ type: 'error', code: 'provider_command_rejected' });
  t.delegate('d2');
  t.response('d2', 'response.created', 'r2');
  expect(t.live.delegatedWork).toBe(true);
  t.response('d2', 'response.completed', 'r2');
  expect(t.live.immediateWork).toBe(false);
  t.live.close();
});

test('closed streams end every active response, one failure only the newest', () => {
  const t = delegations();
  t.response('d1', 'response.created', 'r1');
  t.response('d2', 'response.created', 'r2');
  t.receive(overloaded);
  expect(t.live.delegatedWork).toBe(true);
  t.response('d3', 'response.created', 'r3');
  t.receive(streamsClosed);
  expect(t.live.delegatedWork).toBe(false);
  t.live.close();
});

test('errors for our own commands end no response', () => {
  const t = delegations();
  t.response('d1', 'response.created', 'r1');
  t.live.inject(envelope(), 'silent');
  const appended = t.connections[0]!.sent.at(-1) as { event_id: string };
  t.live.steer(profileText('Answer now.'));
  const steered = t.connections[0]!.sent.at(-1) as { event_id: string };
  for (const id of [appended.event_id, steered.event_id, 'tool_catalog_9', 'delegation_update_9']) {
    t.receive({ ...refusal, error: { ...refusal.error, client_event_id: id } });
    t.receive({ ...overloaded, client_event_id: id });
  }
  t.receive({ ...streamsClosed, client_event_id: steered.event_id });
  expect(t.live.delegatedWork).toBe(true);
  // An identifier that is not ours does not keep the refused response alive.
  t.receive({ ...refusal, error: { ...refusal.error, client_event_id: 'someone' } });
  expect(t.live.delegatedWork).toBe(false);
  t.live.close();
});

test('a refusal ends the response it names, and an unknown name ends none', () => {
  const t = delegations();
  const call = (delegationId: string, responseId: string) =>
    t.receive({
      type: 'response.event',
      delegation_id: delegationId,
      event: {
        type: 'response.output_item.done',
        response_id: responseId,
        item: { type: 'function_call', call_id: responseId, name: 'test', arguments: '{}' },
      },
    });
  t.response('d1', 'response.created', 'r1');
  t.response('d2', 'response.created', 'r2');
  call('d2', 'r2');
  t.receive({ ...refusal, delegation_id: 'unknown' });
  t.receive({ ...refusal, response_id: 'unknown' });
  t.receive({ ...refusal, response_id: 'r1' });
  expect(t.events.at(-1)).toMatchObject({ type: 'error', responseId: 'r1' });
  t.response('d2', 'response.completed', 'r2');
  expect(t.events.filter(({ type }) => type === 'toolRequested')).toHaveLength(1);
  t.response('d1', 'response.created', 'r3');
  t.receive({
    type: 'error',
    delegation_id: 'd1',
    error: { code: 'rate_limit_exceeded', message: 'Too many tokens' },
  });
  expect(t.events.at(-1)).toMatchObject({
    delegationId: 'd1',
    providerStatus: 'rate_limit_exceeded',
  });
  // Only the answered call of the second delegation still waits for its result.
  expect(t.live.delegatedWork).toBe(false);
  t.live.close();
});

test('a continuation refused before its response exists is not waited for', () => {
  const t = delegations();
  t.response('d1', 'response.created', 'r1');
  t.receive({
    type: 'response.event',
    delegation_id: 'd1',
    event: {
      type: 'response.output_item.done',
      response_id: 'r1',
      item: { type: 'function_call', call_id: 'c', name: 'test', arguments: '{}' },
    },
  });
  t.response('d1', 'response.completed', 'r1');
  const call = t.events.find((event) => event.type === 'toolRequested')!;
  t.live.submitToolResult(call.callId, envelope());
  expect(t.live.delegatedWork).toBe(true);
  t.receive(refusal);
  expect(t.live.delegatedWork).toBe(false);
  t.live.close();
});
