import { expect, test } from 'bun:test';
import { effectiveConfig, profileText } from '@ovh/core';
import { encodeAudio, decodeAudio } from '@ovh/core/contracts';
import type { ClientLink, LiveEvent, AudioPacket, PlaybackProgress } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { harness } from './helpers';

function fixture() {
  const { store } = harness();
  const session = store.resume('/test');
  const live = new FakeLive();
  let emit: ((event: LiveEvent) => void) | undefined;
  const subscribe = live.subscribe.bind(live);
  live.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  let timeout: (() => void) | undefined;
  let cancellations = 0;
  const relay = new VoiceRelay({
    store,
    sessionId: session.id,
    live,
    lease: new LastClient(),
    profile: effectiveConfig([], false).values.profile,
    input: () => ({ instructions: profileText('test'), history: [], providerGen: 0 }),
    scheduler: {
      after(ms, callback) {
        expect(ms).toBe(300000);
        timeout = callback;
        return () => {
          cancellations++;
        };
      },
    },
  });
  const clients: {
    link: ClientLink;
    sent: (string | Uint8Array)[];
    closes: number;
    blocked: boolean;
  }[] = [];
  const client = () => {
    const sent: (string | Uint8Array)[] = [];
    const value = { link: undefined as unknown as ClientLink, sent, closes: 0, blocked: false };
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
    clients.push(value);
    relay.attach(value.link);
    return value;
  };
  const state = () => store.snapshot(session.id).session;
  const pcm = (): AudioPacket => {
    const s = state();
    return {
      header: {
        version: 1,
        clientGen: s.clientGen,
        providerGen: s.providerGen,
        playbackEpoch: s.playbackEpoch,
        segment: 0,
        position: 0,
        sampleRate: 24000,
        samples: 2,
      },
      samples: new Int16Array([100, -100]),
    };
  };
  return {
    store,
    live,
    relay,
    state,
    pcm,
    client,
    emit(event: LiveEvent) {
      emit!(event);
    },
    expire() {
      timeout?.();
    },
    get cancellations() {
      return cancellations;
    },
    done() {
      relay.close();
      store.close();
    },
  };
}
const hello = JSON.stringify({
  type: 'hello',
  version: 1,
  resumeToken: 'future',
  lastPlayed: { segment: 0, samplePosition: 0 },
});
test('relay negotiates generations, transports binary PCM, and never logs audio payloads', () => {
  const f = fixture();
  const c = f.client();
  f.relay.receive(c.link, hello);
  f.relay.receive(c.link, hello);
  expect(f.state().providerGen).toBe(1);
  expect(
    c.sent.map((data) => (typeof data === 'string' ? (JSON.parse(data) as unknown) : data)),
  ).toMatchObject([{ type: 'welcome' }, { type: 'ready' }]);
  const packet = f.pcm();
  f.relay.receive(c.link, encodeAudio(packet));
  expect(f.live.audio).toEqual([packet]);
  const stale = f.pcm();
  stale.header.playbackEpoch--;
  f.relay.receive(c.link, encodeAudio(stale));
  expect(f.live.audio).toHaveLength(1);
  f.emit({
    type: 'audio',
    providerGen: 1,
    segment: 0,
    position: 0,
    audio: 'ZACc/w==',
    attribution: 'unknown',
  });
  expect(decodeAudio(c.sent.at(-1) as Uint8Array).samples).toEqual(new Int16Array([100, -100]));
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
  expect(events).not.toContain('"samples":[');
  expect(f.store.events(0).find((event) => event.type === 'playback.received')?.data).toEqual({
    segment: 0,
    position: 0,
    samples: 2,
    playbackEpoch: 1,
  });
  f.done();
});
test('clear adopts exactly the next epoch, sends nothing to provider and accepts conservative progress', () => {
  const f = fixture();
  const c = f.client();
  f.relay.receive(c.link, hello);
  const before = f.state();
  const clear = {
    type: 'clear',
    clientGen: before.clientGen,
    providerGen: before.providerGen,
    playbackEpoch: before.playbackEpoch + 1,
    rendered: 2,
    discarded: 3,
  };
  f.relay.receive(c.link, JSON.stringify(clear));
  f.relay.receive(c.link, JSON.stringify(clear));
  expect(f.state().playbackEpoch).toBe(before.playbackEpoch + 1);
  expect(f.live.received).toHaveLength(0);
  const progress: PlaybackProgress = {
    clientGen: before.clientGen,
    providerGen: before.providerGen,
    playbackEpoch: before.playbackEpoch + 1,
    segment: 0,
    received: 5,
    rendered: 2,
    discarded: 3,
    missing: 0,
    concealed: 100,
    state: 'interrupted',
    status: 'interrupted',
  };
  f.relay.receive(c.link, JSON.stringify({ type: 'receipt', progress }));
  expect(f.live.progress).toEqual([progress]);
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'activity',
      clientGen: before.clientGen,
      providerGen: before.providerGen,
      playbackEpoch: progress.playbackEpoch,
      speaking: true,
      probability: 0.9,
      time: 100,
    }),
  );
  f.relay.receive(
    c.link,
    JSON.stringify({ type: 'receipt', progress: { ...progress, providerGen: 0 } }),
  );
  f.relay.receive(
    c.link,
    JSON.stringify({ type: 'receipt', progress: { ...progress, playbackEpoch: 0 } }),
  );
  expect(f.live.progress).toHaveLength(1);
  expect(f.store.events(0).some((e) => e.type === 'playback.activity')).toBe(true);
  f.done();
});
test('last client wins immediately, stale detach cannot close its replacement, loss closes provider', () => {
  const f = fixture();
  const a = f.client();
  f.relay.receive(a.link, hello);
  const b = f.client();
  expect(a.closes).toBe(1);
  f.relay.receive(b.link, hello);
  expect(f.state().clientGen).toBe(2);
  expect(f.state().providerGen).toBe(2);
  f.relay.detach(a.link);
  f.relay.receive(a.link, hello);
  expect(f.live.accepts(2)).toBe(true);
  f.relay.detach(b.link);
  expect(f.live.accepts(2)).toBe(false);
  expect(f.cancellations).toBeGreaterThan(0);
  f.emit({
    type: 'audio',
    providerGen: 2,
    segment: 0,
    position: 0,
    audio: 'ZACc/w==',
    attribution: 'unknown',
  });
  f.done();
});
test('congestion and hard duration close provider instead of accumulating billed audio', () => {
  const f = fixture();
  const c = f.client();
  f.relay.receive(c.link, hello);
  c.blocked = true;
  f.emit({ type: 'transcript', providerGen: 1, role: 'assistant', text: 'test' });
  expect(c.closes).toBe(1);
  expect(f.live.accepts(1)).toBe(false);
  f.done();
  const g = fixture();
  const d = g.client();
  d.blocked = true;
  g.relay.receive(d.link, hello);
  expect(g.live.accepts(1)).toBe(false);
  g.done();
  const h = fixture();
  const e = h.client();
  h.relay.receive(e.link, hello);
  h.expire();
  h.expire();
  expect(e.closes).toBe(1);
  expect(h.live.accepts(1)).toBe(false);
  h.done();
});
test('malformed control, unsupported heard and epoch jumps fail without leaking input or provider state', () => {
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
    const c = f.client();
    f.relay.receive(c.link, hello);
    f.relay.receive(c.link, bad);
    expect(c.closes).toBe(1);
    expect(f.live.accepts(1)).toBe(false);
    f.done();
  }
  for (const data of [
    new Uint8Array(2),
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
    const c = f.client();
    f.relay.receive(c.link, data);
    expect(c.closes).toBe(1);
    f.done();
  }
  const f = fixture();
  const c = f.client();
  f.relay.receive(c.link, hello);
  f.emit({ type: 'error', providerGen: 1, code: 'provider_error', message: 'provider_error' });
  expect(c.closes).toBe(1);
  f.done();
  const g = fixture();
  const d = g.client();
  g.relay.receive(d.link, hello);
  g.relay.receive(d.link, JSON.stringify({ type: 'finish' }));
  expect(d.closes).toBe(1);
  g.done();
});
test('provider startup failures have a distinct error code and close the connection', () => {
  const f = fixture();
  f.live.connect = () => {
    throw new Error('Configured credential missing');
  };
  const c = f.client();
  f.relay.receive(c.link, hello);
  expect(
    c.sent.map((data) => (typeof data === 'string' ? (JSON.parse(data) as unknown) : data)),
  ).toContainEqual({
    type: 'error',
    providerGen: 1,
    code: 'provider_unavailable',
    message: 'provider_unavailable',
  });
  expect(c.closes).toBe(1);
  f.done();
});
