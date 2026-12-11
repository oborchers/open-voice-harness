import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { effectiveConfig, profileText } from '@ovh/core';
import { encodeAudio, decodeAudio, parseId } from '@ovh/core/contracts';
import type {
  ClientLink,
  LiveEvent,
  AudioPacket,
  PlaybackProgress,
  LiveConnect,
  RuntimeConfig,
  LiveCapabilities,
  ConversationSummarizer,
} from '@ovh/core/contracts';
import type { AttentionSignal } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { ConversationSummaryWorker } from '../../packages/server/src/ingress/conversation-summary';
import type { SummaryPricing } from '../../packages/server/src/ingress/conversation-summary';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { stateUpdates, voiceContext } from '../../packages/server/src/ingress/voice-context';
import { RecoveryBuffer } from '../../packages/server/src/ingress/recovery-buffer';
import { harness } from './helpers';
import { virtualTime } from './time';

export const digest = { hash: (text: string) => createHash('sha256').update(text).digest('hex') };
export function fixture(
  profile: Partial<RuntimeConfig['profile']> = {},
  attention?: AttentionSignal,
  capabilities?: LiveCapabilities,
  summaryModel?: ConversationSummarizer & SummaryPricing,
) {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const session = store.resume('/test');
  const live = new FakeLive();
  if (capabilities) Object.defineProperty(live, 'capabilities', { value: capabilities });
  let emit!: (event: LiveEvent) => void;
  const subscribe = live.subscribe.bind(live);
  live.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  const inputs: LiveConnect[] = [];
  const connect = live.connect.bind(live);
  live.connect = (input) => {
    inputs.push(input);
    connect(input);
  };
  let tokens = 0;
  const relay = new VoiceRelay({
    store,
    sessionId: session.id,
    live,
    lease: new LastClient(),
    profile: {
      ...effectiveConfig([], false).values.profile,
      ...profile,
      strings: {
        ...effectiveConfig([], false).values.profile.strings,
        resume_gap: 'Gap {seconds} messages {messages}',
        resume_brief: 'Back {seconds} tasks {tasks} requests {requests}',
        ...profile.strings,
      },
    },
    input: () => ({ instructions: profileText('test'), history: [], providerGen: 0 }),
    scheduler: time.scheduler,
    digest,
    token: () => `resume-${++tokens}`,
    ...(summaryModel
      ? {
          summary: new ConversationSummaryWorker({
            store,
            id: session.id,
            scheduler: time.scheduler,
            model: summaryModel,
            pricing: summaryModel,
            config: profile.summary ?? { adapter: 'fake' },
          }),
        }
      : {}),
    ...(attention ? { attention } : {}),
  });
  const injected: { text: unknown; mode: string }[] = [];
  live.inject = (text, mode) => {
    injected.push({ text, mode });
  };
  const state = () => store.snapshot(session.id).session;
  function client() {
    const sent: (string | Uint8Array)[] = [];
    const value = {
      link: undefined as unknown as ClientLink,
      sent,
      closes: 0,
      blocked: false,
      controls: () =>
        sent
          .filter((data): data is string => typeof data === 'string')
          .map(
            (data) => JSON.parse(data) as { type: string; resumeToken?: string; reason?: string },
          ),
    };
    value.link = {
      send(data) {
        if (value.blocked) return false;
        sent.push(data);
        return true;
      },
      close() {
        value.closes++;
      },
    };
    relay.attach(value.link);
    return value;
  }
  const pcm = (position = 0): AudioPacket => ({
    header: {
      version: 1,
      clientGen: state().clientGen,
      providerGen: state().providerGen,
      playbackEpoch: state().playbackEpoch,
      segment: 0,
      position,
      sampleRate: 24000,
      samples: 2,
    },
    samples: new Int16Array([100, -100]),
  });
  return {
    store,
    live,
    relay,
    state,
    pcm,
    client,
    inputs,
    injected,
    time,
    emit(event: LiveEvent) {
      emit(event);
    },
    output(position = 0) {
      emit({
        type: 'audio',
        providerGen: state().providerGen,
        segment: 0,
        position,
        audio: 'ZACc/w==',
        attribution: 'unknown',
      });
    },
    hello(c: ReturnType<typeof client>, extra = {}) {
      relay.receive(c.link, JSON.stringify({ type: 'hello', version: 1, ...extra }));
    },
    done() {
      relay.close();
      expect(time.pending).toBe(0);
      store.close();
    },
  };
}
const progress = (packet: AudioPacket): PlaybackProgress => ({
  clientGen: packet.header.clientGen,
  providerGen: packet.header.providerGen,
  playbackEpoch: packet.header.playbackEpoch,
  segment: 0,
  received: 5,
  rendered: 2,
  discarded: 3,
  missing: 0,
  concealed: 100,
  state: 'interrupted',
  status: 'interrupted',
});

test('relay negotiates generations, transports PCM and logs metadata only', () => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  f.hello(c);
  expect(c.controls()).toMatchObject([{ type: 'welcome' }, { type: 'ready' }]);
  expect(f.state().providerGen).toBe(1);
  const packet = f.pcm();
  f.relay.receive(c.link, encodeAudio(packet));
  expect(f.live.audio).toEqual([packet]);
  const stale = f.pcm();
  stale.header.playbackEpoch--;
  f.relay.receive(c.link, encodeAudio(stale));
  expect(f.live.audio).toHaveLength(1);
  f.output();
  expect(decodeAudio(c.sent.at(-1) as Uint8Array).samples).toEqual(packet.samples);
  f.emit({
    type: 'audio',
    providerGen: 0,
    segment: 0,
    position: 0,
    audio: 'AA==',
    attribution: 'unknown',
  });
  const events = JSON.stringify(f.store.events(0));
  expect(events).not.toContain('ZACc/w==');
  expect(events).not.toContain('resume-');
  expect(f.store.events(0).find((event) => event.type === 'playback.received')?.data).toEqual({
    segment: 0,
    position: 0,
    samples: 2,
    playbackEpoch: 1,
  });
  f.done();
});
test('clear accepts one epoch, rejects stale receipts and sends no cancel to provider', () => {
  const f = fixture();
  const c = f.client();
  f.hello(c);
  const clear = { type: 'clear', ...f.pcm().header, playbackEpoch: 2, rendered: 2, discarded: 3 };
  const control = {
    type: clear.type,
    clientGen: clear.clientGen,
    providerGen: clear.providerGen,
    playbackEpoch: clear.playbackEpoch,
    rendered: 2,
    discarded: 3,
  };
  f.relay.receive(c.link, JSON.stringify(control));
  f.relay.receive(c.link, JSON.stringify(control));
  const p = progress(f.pcm());
  f.relay.receive(c.link, JSON.stringify({ type: 'receipt', progress: p }));
  f.relay.receive(c.link, JSON.stringify({ type: 'receipt', progress: { ...p, providerGen: 0 } }));
  f.relay.receive(
    c.link,
    JSON.stringify({ type: 'receipt', progress: { ...p, playbackEpoch: 0 } }),
  );
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'activity',
      clientGen: p.clientGen,
      providerGen: p.providerGen,
      playbackEpoch: p.playbackEpoch,
      speaking: true,
      probability: 0.9,
      time: 100,
    }),
  );
  expect(f.live.progress).toEqual([p]);
  expect(f.live.received).toHaveLength(0);
  expect(f.store.events(0).some((event) => event.type === 'playback.activity')).toBe(true);
  f.done();
});
test('five-second resume preserves provider and replays only unplayed suffix with new client generation', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.output();
  const token = a.controls()[0]!.resumeToken;
  f.relay.detach(a.link);
  expect(f.store.snapshot(f.state().id).session.state).toBe('client_away');
  expect(f.live.accepts(1)).toBe(true);
  f.time.advance(5000);
  f.output(2);
  const b = f.client();
  f.hello(b, { resumeToken: token, lastPlayed: { segment: 0, samplePosition: 1 } });
  expect(f.state()).toMatchObject({ clientGen: 2, providerGen: 1, playbackEpoch: 1 });
  const replay = b.sent
    .filter((data): data is Uint8Array => typeof data !== 'string')
    .map(decodeAudio);
  expect(replay.map((packet) => [...packet.samples])).toEqual([[-100], [100, -100]]);
  expect(replay.every((packet) => packet.header.clientGen === 2)).toBe(true);
  expect(b.controls()[0]!.resumeToken).not.toBe(token);
  f.relay.receive(a.link, JSON.stringify({ type: 'receipt', progress: progress(f.pcm()) }));
  expect(f.live.progress).toHaveLength(0);
  f.done();
});
test('gap bands discard buffered output, speak profile lines and close at grace', () => {
  for (const gap of [5001, 60000, 120001]) {
    const f = fixture();
    const a = f.client();
    f.hello(a);
    f.relay.detach(a.link);
    f.time.advance(gap);
    if (gap > 120000) expect(f.store.snapshot(f.state().id).session.state).toBe('detached');
    const b = f.client();
    f.hello(b, { resumeToken: a.controls()[0]!.resumeToken });
    expect(b.sent.every((data) => typeof data === 'string')).toBe(true);
    expect(
      f.injected.some(
        (item) =>
          item.mode === 'spoken' && String(item.text).includes(gap < 60000 ? 'Gap 5' : 'Back'),
      ),
    ).toBe(true);
    expect(f.state().providerGen).toBe(gap > 120000 ? 2 : 1);
    f.done();
  }
});
test('compare-and-set admits one hello, notifies displaced client and rejects stale links', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  const b = f.client();
  const c = f.client();
  f.hello(c);
  f.hello(b);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'taken_over' });
  expect(b.controls().at(-1)).toMatchObject({ reason: 'taken_over' });
  expect(a.closes).toBe(1);
  expect(b.closes).toBe(1);
  f.relay.detach(a.link);
  f.hello(a);
  expect(f.state().clientGen).toBe(2);
  expect(f.state().providerGen).toBe(1);
  f.relay.detach(c.link);
  f.time.advance(120001);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
});
test('invalid resume is a new takeover without buffered audio', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.output();
  f.relay.detach(a.link);
  const b = f.client();
  f.hello(b, { resumeToken: 'invalid' });
  expect(b.sent.some((data) => typeof data !== 'string')).toBe(false);
  expect(f.state().playbackEpoch).toBe(2);
  f.done();
});
test('expiry and closed restore roles and external state; no fabricated rollover', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Question' });
  f.emit({
    type: 'transcript',
    providerGen: 1,
    role: 'assistant',
    text: 'Unheard generated answer',
  });
  f.emit({
    type: 'ready',
    providerGen: 1,
    expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + 2,
  });
  f.time.advance(5000);
  expect(f.inputs).toHaveLength(2);
  expect(f.inputs[1]!.history).toMatchObject([
    { role: 'user', text: 'Question' },
    { role: 'assistant' },
  ]);
  expect(f.inputs[1]!.history[1]!.text).toBe('Unheard generated answer');
  expect(f.inputs[1]!.historyBoundary).toBe(
    profileText(effectiveConfig([], false).values.profile.strings['history_boundary']!),
  );
  expect(f.inputs[1]!.stateBrief).toMatchObject({ source: 'runtime', kind: 'state' });
  f.emit({ type: 'closed', providerGen: 2, reason: 'expired' });
  f.time.advance(5000);
  expect(f.inputs).toHaveLength(3);
  f.time.advance(60000);
  expect(f.injected.some((item) => item.mode === 'silent')).toBe(false);
  f.done();
});
test('provider failures have bounded retries and cancel every timer', () => {
  const f = fixture();
  f.live.connect = () => {
    throw new Error('Credential unavailable');
  };
  const a = f.client();
  f.hello(a);
  f.time.advance(20000);
  expect(a.closes).toBe(1);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_unavailable' });
  expect(f.time.pending).toBe(0);
  f.done();
  const g = fixture();
  const b = g.client();
  g.hello(b);
  g.emit({ type: 'error', providerGen: 1, code: 'transport_error', message: 'transport_error' });
  g.relay.detach(b.link);
  g.time.advance(250); // a retry may keep the existing grace connection alive
  g.done();
});
test('ten renewals share one hard budget; explicit start can open again', () => {
  const f = fixture({ max_session_seconds: 15 });
  const a = f.client();
  f.hello(a);
  for (let i = 0; i < 10; i++) {
    f.emit({
      type: 'ready',
      providerGen: f.state().providerGen,
      expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + 1,
    });
    f.time.advance(5000);
  }
  expect(f.inputs).toHaveLength(11);
  f.time.advance(5000);
  expect(a.closes).toBe(1);
  expect(f.live.accepts(f.state().providerGen)).toBe(false);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'limit' });
  const b = f.client();
  f.hello(b);
  expect(b.closes).toBe(1);
  const c = f.client();
  f.hello(c, { newStart: true });
  expect(f.live.accepts(f.state().providerGen)).toBe(true);
  f.done();
});
test('malformed messages, epoch jumps, unnegotiated frames and pending finish reject safely', () => {
  for (const bad of [
    '{',
    JSON.stringify({ type: 'receipt', progress: { status: 'heard' } }),
    JSON.stringify({
      type: 'clear',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 500,
      rendered: 0,
      discarded: 0,
    }),
  ]) {
    const f = fixture();
    const a = f.client();
    f.hello(a);
    f.relay.receive(a.link, bad);
    expect(a.closes).toBe(1);
    expect(f.live.accepts(1)).toBe(false);
    f.done();
  }
  for (const data of [
    new Uint8Array(2),
    JSON.stringify({ type: 'finish' }),
    JSON.stringify({
      type: 'activity',
      clientGen: 1,
      providerGen: 0,
      playbackEpoch: 1,
      speaking: true,
      probability: 1,
      time: 0,
    }),
  ]) {
    const f = fixture();
    const a = f.client();
    f.relay.receive(a.link, data);
    expect(a.closes).toBe(1);
    f.done();
  }
});
test('congestion detaches with bounded grace; explicit finish closes immediately', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  a.blocked = true;
  f.emit({ type: 'transcript', providerGen: 1, role: 'assistant', text: 'test' });
  expect(a.closes).toBe(1);
  expect(f.live.accepts(1)).toBe(true);
  f.time.advance(120001);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
  const g = fixture();
  const b = g.client();
  b.blocked = true;
  g.hello(b);
  g.done();
  const h = fixture();
  const c = h.client();
  h.hello(c);
  h.relay.receive(c.link, JSON.stringify({ type: 'finish' }));
  expect(c.closes).toBe(1);
  h.done();
  const j = fixture();
  j.client();
  j.done();
});
test('recovery buffer bounds memory and cuts the cursor inside a segment', () => {
  const f = fixture();
  const buffer = new RecoveryBuffer();
  for (let i = 0; i < 7; i++) {
    const frame = f.pcm(i * 24000);
    frame.samples = new Int16Array(24000);
    frame.header.samples = 24000;
    buffer.append(frame);
  }
  expect(buffer.overflow).toBe(true);
  expect(buffer.covers()).toBe(false);
  expect(buffer.covers({ segment: 0, samplePosition: 1 })).toBe(false);
  expect(buffer.covers({ segment: 0, samplePosition: 60000 })).toBe(true);
  expect(buffer.replay().length).toBe(5);
  expect(buffer.replay({ segment: 0, samplePosition: 60000 })[0]!.samples.length).toBe(12000);
  expect(buffer.replay({ segment: 0, samplePosition: 200000 })).toEqual([]);
  buffer.clear();
  expect(buffer.replay()).toEqual([]);
  f.done();
});
test('recovery profile thresholds must be ordered', () => {
  expect(() => fixture({ recovery: { bufferSeconds: 70, briefAfterSeconds: 60 } })).toThrow(
    'ordered',
  );
  expect(() => fixture({ recovery: { briefAfterSeconds: 150, graceSeconds: 120 } })).toThrow(
    'ordered',
  );
});

test('voice memory bounds transcript deltas and never restores generated assistant text as heard', () => {
  const f = fixture();
  const id = f.state().id;
  f.store.voice.transcript(id, 'user', 'one');
  f.store.voice.transcript(id, 'user', 'two');
  expect(f.store.voice.history(id)).toEqual([{ role: 'user', text: 'onetwo' }]);
  for (let i = 0; i < 80; i++)
    f.store.voice.transcript(id, i % 2 ? 'user' : 'assistant', 'x'.repeat(4096));
  expect(f.store.voice.history(id).length).toBeLessThanOrEqual(64);
  expect(f.store.voice.history(id).every((item) => item.text.length <= 4096)).toBe(true);
  f.done();
});

test('near-full context refreshes external state without provider replacement', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.emit({ type: 'usage', providerGen: 1, seconds: 1, details: {}, contextUsageRatio: 0.95 });
  expect(f.inputs).toHaveLength(1);
  expect(f.injected).toMatchObject([
    { mode: 'silent', text: { source: 'runtime', kind: 'state-part' } },
  ]);
  expect(f.store.events(0).some((event) => event.type === 'external.input')).toBe(true);
  f.done();
});

test('state refresh preserves bounded external details within the provider byte limit', () => {
  const f = fixture();
  const id = f.state().id;
  f.store.putRecord({
    id: parseId('task', 'task_00000000000000000000000001'),
    sessionId: id,
    state: 'running',
    data: { text: 'ä\\"😀'.repeat(1000) },
  });
  const expected = voiceContext(f.store, id).text;
  const parts = stateUpdates(f.store, id);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.map((part) => part.text.replace(/^\d+\/\d+: /, '')).join('')).toBe(expected);
  expect(
    parts.every(
      (part) => new TextEncoder().encode(JSON.stringify({ external: part })).length <= 500,
    ),
  ).toBe(true);
  f.done();
});
test('context pressure refreshes once per threshold crossing, and final usage is retained after explicit close', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  for (const ratio of [0.95, 0.96, 0.5, 0.95])
    f.emit({ type: 'usage', providerGen: 1, seconds: 1, details: {}, contextUsageRatio: ratio });
  f.emit({ type: 'usage', providerGen: 1, seconds: 2, details: {} });
  expect(f.injected.length).toBe(2);
  f.relay.receive(a.link, JSON.stringify({ type: 'finish' }));
  f.emit({ type: 'usage', providerGen: 1, seconds: 2, details: {} });
  f.emit({ type: 'closed', providerGen: 1, reason: 'close_requested' });
  expect(f.store.events(0).at(-1)?.type).toBe('live.closed');
  f.done();
});

test('provider renewal drops old-generation recovery PCM before the next resume', () => {
  const f = fixture();
  const a = f.client();
  f.hello(a);
  f.output(100);
  f.emit({
    type: 'ready',
    providerGen: 1,
    expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + 1,
  });
  f.time.advance(5000);
  f.output();
  f.relay.detach(a.link);
  const b = f.client();
  f.hello(b, {
    resumeToken: a.controls()[0]!.resumeToken,
    lastPlayed: { segment: 0, samplePosition: 0 },
  });
  const replay = b.sent
    .filter((data): data is Uint8Array => typeof data !== 'string')
    .map(decodeAudio);
  expect(replay).toHaveLength(1);
  expect(replay[0]!.header).toMatchObject({ providerGen: 2, position: 0 });
  f.done();
});

test('already expired provider startup cannot create an unbounded renewal loop', () => {
  const f = fixture();
  let connects = 0;
  f.live.connect = (input) => {
    connects++;
    f.emit({ type: 'ready', providerGen: input.providerGen, expiresAt: 1 });
  };
  const a = f.client();
  f.hello(a);
  f.time.advance(20000);
  expect(connects).toBe(4);
  expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_unavailable' });
  expect(a.closes).toBe(1);
  f.done();
});

test('near-future expiry has a minimum connection interval and a persistent renewal ceiling', () => {
  for (const expirySeconds of [1, 4]) {
    const f = fixture({ recovery: { renewalMinSeconds: 5, maxRenewals: 2 } });
    const opened: number[] = [];
    f.live.connect = (input) => {
      opened.push(Date.parse(f.time.clock.now()));
      f.emit({
        type: 'ready',
        providerGen: input.providerGen,
        expiresAt: Math.floor(Date.parse(f.time.clock.now()) / 1000) + expirySeconds,
      });
    };
    const a = f.client();
    f.hello(a);
    f.time.advance(30000);
    expect(opened).toHaveLength(3);
    expect(opened.slice(1).every((time, index) => time - opened[index]! >= 5000)).toBe(true);
    expect(a.controls().at(-1)).toMatchObject({ reason: 'provider_limit' });
    expect(a.closes).toBe(1);
    f.done();
  }
});
test('periodic refresh skips unchanged state and audio-only events, but includes new records and unknown calls', () => {
  const f = fixture({ recovery: { refreshIntervalSeconds: 10, contextRefreshRatio: 0.8 } });
  const a = f.client();
  f.hello(a);
  f.time.advance(10000);
  expect(f.injected).toEqual([]);
  f.store.recordEvent(f.state().id, 'playback.diagnostic', {});
  f.time.advance(10000);
  expect(f.injected).toEqual([]);
  f.store.putRecord({
    id: parseId('task', 'task_00000000000000000000000001'),
    sessionId: f.state().id,
    state: 'running',
    data: { text: 'Pending work' },
  });
  f.store.putRecord({
    id: parseId('call', 'call_00000000000000000000000002'),
    sessionId: f.state().id,
    state: 'unknown',
    data: { name: 'effect', providerCallId: 'once', providerGen: 1, input: {} },
  });
  f.store.putRecord({
    id: parseId('call', 'call_00000000000000000000000003'),
    sessionId: f.state().id,
    state: 'succeeded',
    data: {},
  });
  f.time.advance(10000);
  const count = f.injected.length;
  expect(count).toBeGreaterThan(0);
  expect(JSON.stringify(f.injected)).toContain('unknown');
  f.time.advance(10000);
  expect(f.injected.length).toBe(count);
  f.emit({ type: 'usage', providerGen: 1, seconds: 1, details: {}, contextUsageRatio: 0.85 });
  expect(f.injected.length).toBeGreaterThan(count);
  f.done();
});
