import { expect, test } from 'bun:test';
import { externalEnvelope } from '@ovh/core';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import { geminiLiveUrl } from '@ovh/live';
import { sdpOffer } from '../conformance/live';
import {
  geminiFixture,
  geminiInput as input,
  geminiPorts,
  google,
  rejection,
  ok,
  tick,
} from './gemini-fixture';
import { harness } from './helpers';

const cancel = { event_type: 'interaction.cancel' };
const attach = { event_type: 'interaction.connect', id: 'interaction-1' };

test('the server asks for a peer and tells the page how to treat its data channel', () => {
  const s = geminiFixture();
  s.live.connect(input);
  expect(s.events).toEqual([
    {
      type: 'rtc.offer_requested',
      providerGen: 1,
      channel: {
        label: 'events',
        connection: 1,
        mute: '"output.interrupted"',
        unmute: '"output.audio.start"',
        farewell: JSON.stringify(cancel),
      },
    },
  ]);
  expect(s.requests).toEqual([]);
  s.live.close();
});

test('negotiation creates the interaction, exchanges the SDP with the key and waits for Google', async () => {
  const s = geminiFixture();
  s.live.connect(input);
  const answers: string[] = [];
  const offset = s.events.length;
  expect(await s.live.negotiate(sdpOffer, (sdp) => answers.push(sdp))).toBe('answer-sdp');
  expect(answers).toEqual(['answer-sdp']);
  expect(s.requests.map(({ url, body }) => [url, body])).toEqual([
    [
      'https://generativelanguage.googleapis.com/v1beta/interactions',
      expect.objectContaining({ model: 'gemini-live-1' }) as unknown as object,
    ],
    [
      'https://generativelanguage.googleapis.com/v1beta/interactions/interaction-1:webrtc',
      { offer_sdp: sdpOffer },
    ],
  ]);
  expect(await Promise.all(s.keys.map((key) => Promise.resolve(key)))).toEqual([
    'fixture-key',
    'fixture-key',
  ]);
  expect(s.events.slice(offset)).toEqual(
    ['provider_request', 'provider_authorized', 'provider_session_created'].map((phase) => ({
      type: 'rtc.startup',
      phase,
      providerGen: 1,
    })) as never,
  );
  s.receive(google.connected);
  // Google says it on both channels.
  s.receive(google.connected);
  s.time.advance(10000);
  expect(s.ofType('ready')).toEqual([{ type: 'ready', providerGen: 1 }]);
  expect(s.ofType('error')).toEqual([]);
  // A later offer of the same open peer arms no new deadline.
  await s.live.negotiate(sdpOffer);
  s.time.advance(10000);
  expect(s.ofType('error')).toEqual([]);
  s.live.close();
});

test('the server gives a sign of life every three seconds while it holds the call', async () => {
  const s = geminiFixture();
  await s.listen();
  const offset = s.events.length;
  s.time.advance(9000);
  expect(s.events.slice(offset)).toEqual(
    Array.from({ length: 3 }, () => ({ type: 'rtc.command' as const, providerGen: 1 })),
  );
  s.live.close();
  const closed = s.events.length;
  s.time.advance(9000);
  expect(s.events).toHaveLength(closed);
});

test('a peer that Google never connects ends in one transport error', async () => {
  const s = geminiFixture();
  s.live.connect(input);
  await s.live.negotiate(sdpOffer);
  s.time.advance(4000);
  await s.live.negotiate(sdpOffer);
  s.time.advance(9999);
  expect(s.ofType('error')).toEqual([]);
  s.time.advance(1);
  expect(s.ofType('error')).toEqual([
    {
      type: 'error',
      providerGen: 1,
      code: 'transport_error',
      message: 'Gemini did not connect',
    },
  ]);
  s.live.close();
});

test('negotiation needs a call, runs once at a time and refuses a broken offer', async () => {
  const s = geminiFixture();
  expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
    'message',
    expect.stringContaining('negotiation unavailable'),
  );
  s.live.connect(input);
  const first = s.live.negotiate(sdpOffer);
  expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
    'message',
    expect.stringContaining('negotiation unavailable'),
  );
  await first;
  expect(await rejection(s.live.negotiate('v=0'))).toBeInstanceOf(LiveConnectionRejected);
  expect(s.ofType('error')).toMatchObject([
    { code: 'provider_rejected', message: 'Invalid WebRTC audio offer' },
  ]);
  s.live.close();
});

test.each([
  [{ status: 200, json: () => Promise.resolve({}) }, 'Invalid Gemini interaction response'],
  [{ status: 500, json: () => Promise.resolve({ error: 'down' }) }, 'session creation failed'],
  [
    { status: 429, json: () => Promise.resolve({}), text: () => Promise.reject(new Error()) },
    'session creation failed',
  ],
])('a failed creation is observed and not rejected for good: %#', async (response, message) => {
  const s = geminiFixture();
  s.respond(() => Promise.resolve(response));
  s.live.connect(input);
  expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
    'message',
    expect.stringContaining(message),
  );
  expect(s.ofType('error')).toMatchObject([{ code: 'provider_observation' }]);
  s.live.close();
});

test.each(['', 'x'.repeat(48001)])(
  'an unusable SDP answer of %#. length is refused',
  async (answer) => {
    const s = geminiFixture();
    s.respond((request) =>
      Promise.resolve(
        ok(request.url.endsWith(':webrtc') ? { answer_sdp: answer } : { id: 'interaction-1' }),
      ),
    );
    s.live.connect(input);
    expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
      'message',
      expect.stringContaining('Invalid Gemini SDP response'),
    );
    s.live.close();
  },
);

test('a failure that is not an error is passed on without an error event', async () => {
  const s = geminiFixture();
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
  s.respond(() => Promise.reject('aborted'));
  s.live.connect(input);
  expect(await rejection(s.live.negotiate(sdpOffer))).toBe('aborted');
  expect(s.ofType('error')).toEqual([]);
  s.live.close();
});

test('a call closed while the interaction is created cancels that interaction', async () => {
  const s = geminiFixture();
  let release!: (value: ReturnType<typeof ok>) => void;
  let aborted = false;
  s.respond((request) => {
    request.signal!.addEventListener('abort', () => (aborted = true));
    return new Promise((resolve) => (release = resolve));
  });
  s.holdFor(0);
  s.live.connect(input);
  const negotiation = s.live.negotiate(sdpOffer);
  s.live.close();
  expect(aborted).toBe(true);
  release(ok({ id: 'interaction-1' }));
  expect(await rejection(negotiation)).toHaveProperty(
    'message',
    expect.stringContaining('Stale WebRTC negotiation'),
  );
  expect(s.ofType('error')).toEqual([]);
  s.time.advance(2100);
  expect(s.sockets[0]!.sent).toEqual([attach, cancel]);
  s.time.advance(10000);
  expect(s.time.pending).toBe(0);
});

test('an SDP answer that arrives after the call closed is discarded', async () => {
  const s = geminiFixture();
  let release!: (value: ReturnType<typeof ok>) => void;
  s.respond((request) =>
    request.url.endsWith(':webrtc')
      ? new Promise((resolve) => (release = resolve))
      : Promise.resolve(ok({ id: 'interaction-1' })),
  );
  s.live.connect(input);
  const answers: string[] = [];
  const negotiation = s.live.negotiate(sdpOffer, (sdp) => answers.push(sdp));
  await tick();
  s.live.close();
  release(ok({ answer_sdp: 'late' }));
  expect(await rejection(negotiation)).toHaveProperty(
    'message',
    expect.stringContaining('Stale WebRTC negotiation'),
  );
  expect(answers).toEqual([]);
  expect(s.ofType('error')).toEqual([]);
});

test('a long message arrives in parts, and only the current peer is heard', async () => {
  const s = geminiFixture();
  await s.listen();
  const message = JSON.stringify(google.delta('tr_0', 'word '.repeat(4000)));
  const offset = s.events.length;
  for (let start = 0; start < message.length; start += 10000)
    s.live.providerEvent(1, message.slice(start, start + 10000), start + 10000 < message.length);
  expect(s.events.slice(offset)).toMatchObject([
    { type: 'transcript', text: 'word '.repeat(4000) },
  ]);
  // A message of a peer that does not exist is dropped.
  const known = s.events.length;
  s.live.providerEvent(2, message, false);
  expect(s.events).toHaveLength(known);
  s.receive(google.reconnect);
  const next = s.events.length;
  s.live.providerEvent(1, message, false);
  expect(s.events).toHaveLength(next);
  // A new call starts clean, also after an unfinished message.
  s.live.providerEvent(2, message.slice(0, 100), true);
  await s.listen({ ...input, providerGen: 2 });
  s.receive(google.audioStart);
  expect(s.events.at(-1)).toMatchObject({ type: 'outputStarted', providerGen: 2 });
  s.live.close();
});

test('a message beyond the limit is dropped with its rest, and the next one is read', async () => {
  const s = geminiFixture();
  await s.listen();
  const offset = s.events.length;
  s.live.providerEvent(1, 'x'.repeat(512 * 1024 + 1), true);
  s.live.providerEvent(1, JSON.stringify(google.audioStart), false);
  expect(s.events).toHaveLength(offset);
  s.receive(google.audioStart);
  expect(s.events.slice(offset)).toMatchObject([{ type: 'outputStarted' }]);
  s.live.close();
});

test('a tool result waits for the next peer instead of getting lost', async () => {
  const s = geminiFixture();
  const { store } = harness(undefined, s.time.clock);
  const result = externalEnvelope(store, store.create('/test').id, {
    id: 'result',
    kind: 'result',
    source: 'test',
    time: s.time.clock.now(),
    text: '{"status":"succeeded"}',
  });
  await s.listen({ ...input, tools: [{ name: 'read', description: 'Read', parameters: {} }] });
  s.receive(google.call('call', 'read'));
  // Google drains its server.
  s.receive(google.reconnect);
  const offset = s.events.length;
  s.live.submitToolResult('call', result);
  await s.live.negotiate(sdpOffer);
  expect(s.commands(offset)).toEqual([]);
  s.receive(google.connected);
  expect(s.commands(offset)).toMatchObject([{ event_type: 'function_result', call_id: 'call' }]);
  expect(s.events.at(-1)).toMatchObject({ type: 'ready' });
  s.receive(google.reconnect);
  await s.live.negotiate(sdpOffer);
  s.receive(google.connected);
  expect(s.commands(offset)).toHaveLength(2);
  s.live.close();
  store.close();
});

test('a listener that closes on the lost peer gets no new offer request', async () => {
  const s = geminiFixture();
  await s.listen();
  s.live.subscribe((event) => {
    if (event.type === 'rtc.disconnected') s.live.close();
  });
  s.receive(google.reconnect);
  expect(s.ofType('rtc.offer_requested')).toHaveLength(1);
  expect(s.ofType('closed')).toHaveLength(1);
});

test('closing lets the page say the farewell first and cancels on the control connection', async () => {
  const s = geminiFixture();
  s.holdFor(0);
  await s.listen();
  const offset = s.events.length;
  s.live.close('call_ended');
  expect(s.events.slice(offset)).toEqual([
    { type: 'rtc.close_requested', providerGen: 1 },
    { type: 'closed', providerGen: 1, reason: 'call_ended' },
  ]);
  expect(s.sockets).toHaveLength(0);
  s.time.advance(2100);
  expect(s.sockets).toMatchObject([{ url: geminiLiveUrl, sent: [attach, cancel], closes: 1 }]);
  s.time.advance(60000);
  expect(s.sockets).toHaveLength(1);
  expect(s.time.pending).toBe(0);
});

test('a vanished page holds the interaction for 43 seconds before Google accepts the cancel', async () => {
  const s = geminiFixture();
  s.holdFor(43000);
  await s.listen();
  // The page is gone: nothing answers the close request, only the control connection is left.
  s.live.close('client_away');
  s.time.advance(43000);
  expect(s.sockets.length).toBeGreaterThan(15);
  expect(s.sockets.every(({ sent, closes }) => sent.length === 1 && closes === 1)).toBe(true);
  s.time.advance(3000);
  expect(s.sockets.at(-1)!.sent).toEqual([attach, cancel]);
  const attempts = s.sockets.length;
  s.time.advance(120000);
  expect(s.sockets).toHaveLength(attempts);
  expect(s.time.pending).toBe(0);
});

test('an interaction that stays held is reported as unconfirmed after 45 attempts', () => {
  const s = geminiPorts();
  s.holdFor(3600_000);
  let unconfirmed = 0;
  s.sessions.end('interaction-1', () => unconfirmed++);
  s.time.advance(3600_000);
  expect(s.sockets).toHaveLength(45);
  expect(unconfirmed).toBe(1);
  expect(s.time.pending).toBe(0);
});

type Ports = ReturnType<typeof geminiPorts>;
function answerEnd(s: Ports, answer: (socket: Ports['sockets'][number]) => void) {
  s.onOpen((socket) => {
    s.time.advance(0);
    s.time.scheduler.after(10, () => answer(socket));
  });
  let unconfirmed = 0;
  s.sessions.end('interaction-1', () => unconfirmed++);
  s.time.advance(2100);
  return () => unconfirmed;
}

test.each([
  [
    'an ended interaction',
    google.error('Interaction has already ended and cannot be reconnected.'),
  ],
  ['a completed interaction', google.completed],
  ['a cancelled interaction', google.cancelled],
])('the cancel is done for %s', (_name, message) => {
  const s = geminiPorts();
  answerEnd(s, ({ events }) => events.message(JSON.stringify(message)));
  s.time.advance(60000);
  expect(s.sockets).toHaveLength(1);
  expect(s.sockets[0]!.closes).toBe(1);
  expect(s.time.pending).toBe(0);
});

test.each([
  ['no answer within five seconds', () => {}],
  ['a connection that closes', (socket: Ports['sockets'][number]) => socket.events.closed(1006)],
  ['a transport error', (socket: Ports['sockets'][number]) => socket.events.error()],
  [
    'an unreadable or unrelated message',
    (socket: Ports['sockets'][number]) => {
      socket.events.message('not json');
      socket.events.message(JSON.stringify(google.status('idle')));
    },
  ],
] as const)('the cancel is asked again after %s', (_name, answer) => {
  const s = geminiPorts();
  const unconfirmed = answerEnd(s, answer);
  s.time.advance(8000);
  expect(s.sockets.length).toBeGreaterThanOrEqual(2);
  expect(s.sockets[0]!.closes).toBe(1);
  expect(unconfirmed()).toBe(0);
});

test('a rejected control handshake ends the attempts, another failure to open repeats them', () => {
  const rejected = geminiPorts();
  answerEnd(rejected, ({ events }) => events.error('rejected'));
  rejected.time.advance(60000);
  expect(rejected.sockets).toHaveLength(1);
  expect(rejected.time.pending).toBe(0);
  for (const [error, attempts] of [
    [new LiveConnectionRejected('No key'), 1],
    [new Error('offline'), 3],
  ] as const) {
    const s = geminiPorts();
    let opened = 0;
    s.onOpen(() => {
      opened++;
      throw error;
    });
    s.sessions.end('interaction-1', () => {});
    s.time.advance(6000);
    expect(opened).toBe(attempts);
  }
});

/** Google's list: what is kept for a call, and what a fresh read gives after a refusal. */
function voiceList(kept: string[], fresh: string[]) {
  const reads: (boolean | undefined)[] = [];
  const listed = (ids: string[]) =>
    Promise.resolve(ids.map((value) => ({ value, label: value, language: 'de-DE' })));
  return {
    reads,
    voices: {
      known: () => listed(kept),
      read: (_language: string, again?: boolean) => {
        reads.push(again);
        return listed(fresh);
      },
    },
  };
}
const refused = {
  status: 400,
  json: () => Promise.resolve({ error: { message: 'Unknown voice' } }),
};
const german = { ...input, language: 'de-DE', voice: 'de-de-gone-1' };
const spoken = (request: { body: unknown }) =>
  (request.body as { generation_config: { speech_config: { voice: string }[] } }).generation_config
    .speech_config[0]!.voice;

/** Google refuses the first creation and takes every later one. */
function refusingOnce(voices: Parameters<typeof geminiFixture>[1]) {
  const s = geminiFixture(undefined, voices);
  let creations = 0;
  s.respond((request) => {
    if (request.url.endsWith(':webrtc')) return Promise.resolve(ok({ answer_sdp: 'answer-sdp' }));
    return Promise.resolve(creations++ ? ok({ id: 'interaction-2' }) : refused);
  });
  return s;
}

test('a refused start takes another voice once when Google no longer lists the chosen one', async () => {
  const list = voiceList(['de-de-gone-1'], ['de-de-assistant-5']);
  const s = refusingOnce(list.voices);
  s.live.connect(german);
  await s.live.negotiate(sdpOffer);
  expect(list.reads).toEqual([true]);
  expect(s.requests.slice(0, 2).map(spoken)).toEqual(['de-de-gone-1', 'de-de-assistant-5']);
  expect(s.ofType('voiceReplaced')).toMatchObject([
    { voice: 'de-de-assistant-5', replaced: 'de-de-gone-1' },
  ]);
  expect(s.ofType('error')).toEqual([]);
  s.live.close();
});

test('a refused start says which voice is gone when there is no other one', async () => {
  const s = refusingOnce(voiceList(['de-de-gone-1'], []).voices);
  s.live.connect(german);
  expect(await rejection(s.live.negotiate(sdpOffer))).toHaveProperty(
    'message',
    'Google no longer offers the voice de-de-gone-1. Choose another voice in Settings.',
  );
  expect(s.requests).toHaveLength(1);
  s.live.close();
});

test('a refusal for another reason is passed on without a second attempt', async () => {
  const s = refusingOnce(voiceList(['de-de-gone-1'], ['de-de-gone-1']).voices);
  s.live.connect(german);
  expect(await rejection(s.live.negotiate(sdpOffer))).toBeInstanceOf(LiveConnectionRejected);
  expect(s.requests).toHaveLength(1);
  expect(s.ofType('error')).toMatchObject([{ code: 'provider_rejected' }]);
  s.live.close();
});
