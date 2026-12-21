import { resolvedLive } from '../live/configured-adapter';
import { expect, test } from 'bun:test';
import { rtcFixture } from './rtc-fixture';
import {
  effectiveConfig,
  profileText,
  MessageDelivery,
  Messages,
  PendingInputs,
  StateAttention,
} from '@ovh/core';
import { GptWebRtc } from '@ovh/live';
import type {
  ClientLink,
  AudioWelcome,
  AttentionSignal,
  LiveSocketEvents,
  LiveEvent,
  RuntimeConfig,
  WebRtcProvider,
} from '@ovh/core/contracts';
import { VoiceRelay } from '../../packages/server/src/ingress/audio';
import { LastClient } from '../../packages/server/src/ingress/lease';
import { harness } from './helpers';
import { virtualTime } from './time';
import { digest } from './relay.test';

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function fixture(
  profile: Partial<RuntimeConfig['profile']> & { maxSessionSeconds?: number } = {},
  attention?: AttentionSignal,
) {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const id = store.resume('/test').id;
  const peers: LiveSocketEvents[] = [];
  const requests: object[] = [];
  const commands: Record<string, unknown>[] = [];
  const provider: WebRtcProvider = {
    create(input) {
      requests.push(input);
      return Promise.resolve({
        answer: 'answer',
        attach(events) {
          peers.push(events);
          return Promise.resolve({
            send(data) {
              commands.push(JSON.parse(data) as Record<string, unknown>);
              return true;
            },
            close() {},
          });
        },
        close: () => Promise.resolve(),
      });
    },
  };
  const live = new GptWebRtc(provider, time.scheduler, digest, 1000);
  let emit!: (event: LiveEvent) => void;
  const subscribe = live.subscribe.bind(live);
  live.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  let tokens = 0;
  const { maxSessionSeconds, ...overrides } = profile;
  const configured = {
    ...effectiveConfig([], false).values.profile,
    live: { adapter: 'gpt-live', adapters: { 'gpt-live': { responsesModel: 'test-backend' } } },
    prompt: 'prompt',
    recovery: { renewalMinSeconds: 1 },
    ...overrides,
  };
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live,
    lease: new LastClient(),
    profile: configured,
    resolved: {
      ...resolvedLive(configured),
      ...(maxSessionSeconds === undefined ? {} : { maxSessionSeconds }),
    },
    input: () => ({
      instructions: profileText('prompt'),
      history: [],
      providerGen: 0,
      model: 'gpt-live-1.1',
      voice: 'nuri',
      options: { backendModel: 'test-backend' },
    }),
    scheduler: time.scheduler,
    digest,
    token: () => `token-${++tokens}`,
    ...(attention ? { attention } : {}),
  });
  const state = () => store.snapshot(id).session;
  const generations = () => ({
    clientGen: state().clientGen,
    providerGen: state().providerGen,
    playbackEpoch: state().playbackEpoch,
  });
  function client() {
    const sent: Record<string, unknown>[] = [];
    let closes = 0;
    const link: ClientLink = {
      send(data) {
        if (typeof data === 'string') sent.push(JSON.parse(data) as Record<string, unknown>);
        return true;
      },
      close() {
        closes++;
      },
    };
    relay.attach(link);
    const send = (control: object) => relay.receive(link, JSON.stringify(control));
    const hello = () => send({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true });
    const offer = () => send({ type: 'webrtc_offer', ...generations(), sdp: 'offer' });
    const wake = () => send({ type: 'power', state: 'wake', ...generations() });
    return {
      link,
      send,
      sent,
      hello,
      offer,
      wake,
      get closes() {
        return closes;
      },
    };
  }
  return {
    live,
    relay,
    store,
    id,
    time,
    requests,
    commands,
    peers,
    state,
    generations,
    client,
    emit(event: LiveEvent) {
      emit(event);
    },
    done() {
      relay.close();
      store.close();
      expect(time.pending).toBe(0);
    },
  };
}

test('RTC offers consume the original hard budget even before attachment and cannot reopen after limit', async () => {
  const f = fixture({ maxSessionSeconds: 2 });
  const c = f.client();
  c.hello();
  f.time.advance(1500);
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(1);
  f.time.advance(500);
  expect(c.sent.some((e) => e['reason'] === 'limit')).toBe(true);
  expect(c.closes).toBe(1);
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(1);
  f.done();
});
test('RTC provider failures require a new budgeted offer and stop at the durable renewal ceiling', async () => {
  const f = fixture({ recovery: { renewalMinSeconds: 1, maxRenewals: 1 } });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(1);
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Recent speech' });
  f.peers[0]!.message(
    JSON.stringify({
      type: 'session.closed',
      event_id: 'closed',
      reason: 'transport_closed',
      usage: { seconds: 0 },
    }),
  );
  f.time.advance(999);
  await settle();
  expect(f.requests).toHaveLength(1);
  f.time.advance(1);
  await settle();
  expect(c.sent.at(-1)).toMatchObject({ type: 'rtc.offer_requested', providerGen: 2 });
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(2);
  f.peers[1]!.message(
    JSON.stringify({
      type: 'session.closed',
      event_id: 'closed_again',
      reason: 'transport_closed',
      usage: { seconds: 0 },
    }),
  );
  f.time.advance(1000);
  await settle();
  expect(c.sent.some((e) => e['reason'] === 'provider_limit')).toBe(true);
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(2);
  f.done();
});
test('RTC idle wake requests a new offer and enforces the separate hourly wake ceiling', async () => {
  const f = fixture({
    idle: {
      policy: 'auto',
      standbyAfterSeconds: 5,
      closeAfterSeconds: 6,
      wakeMinSeconds: 1,
      maxWakesPerHour: 1,
    },
  });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  f.time.advance(6000);
  expect(c.sent.some((e) => e['power'] === 'closed')).toBe(true);
  c.wake();
  const generation = f.state().providerGen;
  expect(c.sent.at(-1)).toMatchObject({ type: 'rtc.offer_requested', providerGen: generation });
  expect(f.requests).toHaveLength(1);
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(2);
  f.time.advance(6000);
  c.wake();
  expect(c.sent.some((e) => e['reason'] === 'wake_limit')).toBe(true);
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(2);
  f.done();
});
test('sideband recovery stays inside the original session budget and late attachment cannot resurrect it', async () => {
  const f = fixture({ maxSessionSeconds: 1 });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Recent speech' });
  f.peers[0]!.closed();
  expect(c.sent.at(-1)).toMatchObject({ type: 'rtc.disconnected' });
  f.time.advance(1000);
  await settle();
  expect(c.sent.some((e) => e['reason'] === 'limit')).toBe(true);
  expect(f.peers).toHaveLength(1);
  f.done();
});
test('RTC control disconnection closes provider after the existing grace without creating another session', async () => {
  const f = fixture({
    idle: { policy: 'active' },
    recovery: { graceSeconds: 120, renewalMinSeconds: 1 },
  });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  f.relay.detach(c.link);
  f.time.advance(120001);
  await settle();
  expect(f.store.snapshot(f.id).session.state).toBe('detached');
  expect(f.requests).toHaveLength(1);
  expect(f.live.power('standby')).toBe(false);
  f.done();
});

test('a silent call can reattach its sideband and resume its browser within the idle window', async () => {
  const f = fixture();
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  f.time.advance(400000);
  f.peers[0]!.closed();
  expect(c.sent.at(-1)).toMatchObject({ type: 'rtc.disconnected' });
  f.time.advance(1000);
  await settle();
  expect(f.peers).toHaveLength(2);
  expect(f.requests).toHaveLength(1);

  const next = f.client();
  const welcome = c.sent.find(({ type }) => type === 'welcome');
  next.send({
    type: 'hello',
    version: 1,
    capabilities: ['rtc'],
    resumeToken: welcome?.['resumeToken'],
  });
  expect(next.sent.at(-1)).toMatchObject({ type: 'rtc.offer_requested', providerGen: 2 });
  next.offer();
  await settle();
  expect(f.requests).toHaveLength(2);
  f.done();
});

test('WebRTC durable attention receives relay receipts and finishes uncertain without content attribution', async () => {
  const attention: StateAttention = new StateAttention((): { count: number; summary: string } => ({
    count:
      messages?.list().filter((v) => ['queued', 'uncertain'].includes(v.message.state)).length ?? 0,
    summary: '',
  }));
  const f = fixture({ idle: { policy: 'active' } }, attention);
  let next = 100;
  const ids = { next: (prefix: string) => `${prefix}_${(++next).toString().padStart(26, '0')}` };
  const ports = {
    store: f.store,
    sessionId: f.id,
    clock: f.time.clock,
    scheduler: f.time.scheduler,
    ids,
    attention,
  };
  const inputs = new PendingInputs(ports);
  const messages = new Messages({ ...ports, inputs });
  const delivery = new MessageDelivery(messages);
  attention.bindDelivery(delivery);
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  const message = messages.notify({ text: 'Result ready', sender: 'worker', priority: 'pause' });
  f.time.advance(500);
  const append = f.commands.find((e) => e['type'] === 'session.commentary.append')!;
  expect(append).toBeDefined();
  f.peers[0]!.message(
    JSON.stringify({ type: 'session.commentary.appended', client_event_id: append['event_id'] }),
  );
  c.send({
    type: 'receipt',
    progress: {
      ...f.generations(),
      segment: 0,
      received: 100,
      rendered: 100,
      discarded: 0,
      missing: 0,
      concealed: 0,
      state: 'running',
      status: 'uncertain',
      samplePosition: 100,
      positionConfidence: 'exact',
      evidence: {
        attribution: 'unknown',
        endConfirmed: false,
        deviceKnown: false,
        uninterrupted: true,
      },
    },
  });
  expect(messages.get(message.message.id).attempts[0]!.data).toMatchObject({
    accepted: true,
    progress: { rendered: 100, status: 'uncertain' },
  });
  expect(messages.get(message.message.id).message.state).not.toBe('heard');
  const media = (playing: boolean) =>
    f.relay.receive(
      c.link,
      JSON.stringify({
        type: 'media_output',
        clientGen: f.state().clientGen,
        providerGen: f.state().providerGen,
        playbackEpoch: f.state().playbackEpoch,
        time: 0,
        playing,
      }),
    );
  media(true);
  // Output that runs holds the attempt, however long, and its end settles it.
  f.time.advance(30000);
  expect(messages.get(message.message.id).attempts[0]?.state).toBe('pending');
  media(false);
  const final = messages.get(message.message.id);
  expect(final.message.state).toBe('uncertain');
  expect(final.attempts).toHaveLength(1);
  expect(final.attempts.every((attempt) => attempt.state === 'uncertain')).toBe(true);
  delivery.close();
  messages.close();
  inputs.close();
  f.done();
});

test('GPT-Live transcript stays uncertain after WebRTC silence and local stop', async () => {
  const f = fixture();
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  const media = rtcFixture();
  media.rtc.configure(
    c.sent.find((event) => event['type'] === 'welcome') as unknown as AudioWelcome,
  );
  media.events.control = (control) => {
    media.controls.push(control);
    c.send(control);
  };
  await media.open();

  const fragment = (eventId: string, delta: string, startMs: number, endMs: number) =>
    f.peers[0]!.message(
      JSON.stringify({
        type: 'session.output_transcript.delta',
        event_id: eventId,
        delta,
        start_ms: startMs,
        end_ms: endMs,
      }),
    );
  fragment('first', 'The answer', 0, 100);
  await media.tick(true);
  for (let i = 0; i < 6; i++) await media.tick();

  expect(media.controls.filter((control) => control.type === 'media_output')).toMatchObject([
    { playing: true },
    { playing: false },
  ]);
  expect(media.controls.at(-1)).toMatchObject({
    type: 'receipt',
    progress: { status: 'uncertain', evidence: { endConfirmed: false } },
  });
  expect(f.store.conversations.history(f.id)).toMatchObject([
    { role: 'assistant', text: 'The answer', hearing: 'uncertain' },
  ]);

  fragment('second', ' continues.', 700, 800);
  await media.tick(true);
  media.rtc.stop();
  expect(f.store.events(0).some((event) => event.type === 'playback.clear')).toBe(true);
  expect(f.store.conversations.history(f.id)).toMatchObject([
    { role: 'assistant', text: 'The answer', hearing: 'uncertain' },
    { role: 'assistant', text: ' continues.', hearing: 'uncertain' },
  ]);
  media.rtc.closePeer();
  f.done();
});

test('RTC device output end releases idle and standby speech wake measures device first output, never sideband reflection', async () => {
  const f = fixture({ idle: { policy: 'auto', standbyAfterSeconds: 5, closeAfterSeconds: 8 } });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  const media = (playing: boolean, generation = f.state().providerGen) =>
    c.send({
      type: 'media_output',
      ...f.generations(),
      providerGen: generation,
      playing,
      time: 100,
    });
  media(true);
  f.time.advance(9000);
  expect(c.sent.some((e) => e['power'] === 'closed')).toBe(false);
  media(false, 0);
  f.time.advance(1000);
  expect(c.sent.some((e) => e['power'] === 'closed')).toBe(false);
  media(false);
  f.time.advance(5000);
  f.peers[0]!.message(JSON.stringify({ type: 'session.paused', event_id: 'paused' }));
  expect(c.sent.at(-1)).toMatchObject({ power: 'standby' });
  c.wake();
  f.time.advance(120);
  f.peers[0]!.message(JSON.stringify({ type: 'session.resumed', event_id: 'resumed' }));
  expect(f.store.events(0).filter((e) => e.type === 'wake.ready')).toHaveLength(1);
  f.peers[0]!.message(JSON.stringify({ type: 'session.output_audio.delta', delta: '6APoAw==' }));
  expect(f.store.events(0).filter((e) => e.type === 'wake.first_output')).toHaveLength(0);
  f.time.advance(180);
  media(true);
  expect(f.store.events(0).filter((e) => e.type === 'wake.first_output')).toHaveLength(1);
  expect(f.requests).toHaveLength(1);
  media(false);
  f.time.advance(8250);
  expect(c.sent.some((e) => e['power'] === 'closed')).toBe(true);
  f.done();
});

test('RTC idle provider closure delivers close_requested before closed power to the actual relay client', async () => {
  const f = fixture({ idle: { policy: 'auto', standbyAfterSeconds: 5, closeAfterSeconds: 6 } });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  const before = c.sent.length;
  f.time.advance(6250);
  const terminal = c.sent.slice(before);
  expect(terminal.find((e) => e['type'] === 'rtc.close_requested')).toMatchObject({
    providerGen: f.state().providerGen,
  });
  expect(terminal.findIndex((e) => e['type'] === 'rtc.close_requested')).toBeLessThan(
    terminal.findIndex((e) => e['power'] === 'closed'),
  );
  expect(f.store.events(0).some((e) => e.type === 'live.rtc.close_requested')).toBe(true);
  f.done();
});

test('RTC remote-stream observations feed the new idle policy without queue or repeated silence keeping it open', async () => {
  const f = fixture({ idle: { policy: 'auto', standbyAfterSeconds: 5, closeAfterSeconds: 6 } });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  const media = rtcFixture();
  media.rtc.configure(
    c.sent.find((event) => event['type'] === 'welcome') as unknown as AudioWelcome,
  );
  media.events.control = (control) => {
    media.controls.push(control);
    c.send(control);
  };
  await media.open();
  await media.tick();
  await media.tick(true);
  f.time.advance(7000);
  expect(c.sent.some((event) => event['power'] === 'closed')).toBe(false);
  for (let i = 0; i < 6; i++) await media.tick();
  expect(media.controls.at(-2)).toMatchObject({ type: 'media_output', playing: false });
  for (let i = 0; i < 6; i++) {
    c.send({ type: 'media_output', ...f.generations(), playing: false, time: i * 1000 });
    c.send({ type: 'diagnostic', ...f.generations(), queueSamples: 24000, time: i * 1000 });
    f.time.advance(1000);
  }
  expect(c.sent.some((event) => event['power'] === 'closed')).toBe(true);
  expect(f.store.events(0).some((event) => event.type === 'idle.closed')).toBe(true);
  expect(c.sent.some((event) => event['type'] === 'rtc.close_requested')).toBe(true);
  media.rtc.closePeer();
  f.done();
});

test('obsolete client fixture is rejected before provider reservation, including replacement of an active browser', async () => {
  const { hello } = await import('../fixtures/stale-client.js');
  const f = fixture();
  const obsolete = f.client();
  obsolete.send(hello);
  expect(obsolete.sent.at(-1)).toMatchObject({ reason: 'client_outdated' });
  expect(obsolete.closes).toBe(1);
  expect(f.requests).toHaveLength(0);
  expect(f.store.events(0).some((event) => event.type === 'provider.opened')).toBe(false);
  const current = f.client();
  current.hello();
  current.offer();
  await settle();
  const replacement = f.client();
  replacement.send(hello);
  expect(replacement.closes).toBe(1);
  expect(current.closes).toBe(0);
  expect(f.requests).toHaveLength(1);
  f.done();
});

test('a slow RTC offer does not restart the provider, and an observed failed peer can retry', () => {
  const f = fixture();
  const c = f.client();
  c.hello();
  f.time.advance(60000);
  expect(c.sent.filter((event) => event['type'] === 'rtc.offer_requested')).toHaveLength(1);
  expect(c.sent.some((event) => event['reason'] === 'provider_unavailable')).toBe(false);
  f.relay.receive(
    c.link,
    JSON.stringify({
      type: 'webrtc_failed',
      clientGen: f.state().clientGen,
      providerGen: f.state().providerGen,
      playbackEpoch: f.state().playbackEpoch,
    }),
  );
  f.time.advance(250);
  expect(c.sent.filter((event) => event['type'] === 'rtc.offer_requested')).toHaveLength(2);
  f.done();
});

test('a WebRTC provider transport error reopens media on the existing browser socket', async () => {
  const f = fixture();
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
  const id = f.state().id;
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Recent speech' });
  f.emit({
    type: 'error',
    providerGen: 1,
    code: 'transport_error',
    message: 'Socket write failed',
  });
  f.time.advance(1000);
  expect(
    c.sent.find((event) => event['type'] === 'rtc.offer_requested' && event['providerGen'] === 2),
  ).toBeDefined();
  c.offer();
  await settle();
  expect(f.requests).toHaveLength(2);
  expect(f.state()).toMatchObject({ id, clientGen: 1, providerGen: 2 });
  expect(f.relay.callState).toEqual({ active: true, ready: true });
  expect(c.closes).toBe(0);
  c.send({ type: 'finish' });
  f.time.advance(120_000);
  expect(f.requests).toHaveLength(2);
  expect(f.store.events(0).filter((event) => event.type === 'provider.retry')).toHaveLength(1);
  f.done();
});
