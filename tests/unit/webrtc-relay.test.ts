import { expect, test } from 'bun:test';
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
  AttentionSignal,
  LiveConnect,
  LiveSocketEvents,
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
function fixture(profile: Partial<RuntimeConfig['profile']> = {}, attention?: AttentionSignal) {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const id = store.resume('/test').id;
  const peers: LiveSocketEvents[] = [];
  const requests: LiveConnect[] = [];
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
  let tokens = 0;
  const relay = new VoiceRelay({
    store,
    sessionId: id,
    live,
    lease: new LastClient(),
    profile: {
      ...effectiveConfig([], false).values.profile,
      live: { adapter: 'gpt-live', transport: 'webrtc' },
      recovery: { renewalMinSeconds: 1 },
      ...profile,
    },
    input: () => ({
      instructions: profileText('prompt'),
      history: [],
      providerGen: 0,
      model: 'gpt-live-1.1',
      voice: 'nuri',
      backendModel: 'test-backend',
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
    const hello = () => send({ type: 'hello', version: 1, newStart: true });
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
    done() {
      relay.close();
      store.close();
      expect(time.pending).toBe(0);
    },
  };
}

test('RTC offers consume the original hard budget even before attachment and cannot reopen after limit', async () => {
  const f = fixture({ max_session_seconds: 2 });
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
  f.peers[0]!.message(
    JSON.stringify({
      type: 'session.closed',
      event_id: 'closed',
      reason: 'expired',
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
      reason: 'expired',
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
    idle: { standbyAfterSeconds: 5, closeAfterSeconds: 6, wakeMinSeconds: 1, maxWakesPerHour: 1 },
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
  const f = fixture({ max_session_seconds: 1 });
  const c = f.client();
  c.hello();
  c.offer();
  await settle();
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
  f.time.advance(30000);
  const final = messages.get(message.message.id);
  expect(final.message.state).toBe('uncertain');
  expect(final.attempts).toHaveLength(2);
  expect(final.attempts.every((attempt) => attempt.state === 'uncertain')).toBe(true);
  delivery.close();
  messages.close();
  inputs.close();
  f.done();
});
