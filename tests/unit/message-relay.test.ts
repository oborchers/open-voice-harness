import { expect, test } from 'bun:test';
import { MessageDelivery, Messages, PendingInputs, StateAttention } from '@ovh/core';
import type { DeliveryEvidence, ExternalEnvelope, PlaybackProgress } from '@ovh/core/contracts';
import { fixture } from './relay.test';
import { gptLiveCapabilities } from '@ovh/live';
import { voiceSnapshot } from '../../packages/server/src/ingress/voice-context';

function setup() {
  const attention: StateAttention = new StateAttention((): { count: number; summary: string } => ({
    count:
      messages?.list().filter((v) => ['queued', 'uncertain'].includes(v.message.state)).length ?? 0,
    summary: '',
  }));
  const f = fixture({ idle: { policy: 'active' } }, attention, gptLiveCapabilities);
  let next = 100;
  const ids = { next: (prefix: string) => `${prefix}_${(++next).toString().padStart(26, '0')}` };
  const ports = { store: f.store, sessionId: f.state().id, ...f.time, ids, attention };
  const inputs = new PendingInputs(ports);
  const messages = new Messages({ ...ports, inputs });
  const delivery = new MessageDelivery(messages);
  attention.bindDelivery(delivery);
  const client = f.client();
  f.hello(client);
  function control(extra: { type: string; [key: string]: unknown }) {
    if (extra.type === 'receipt') {
      f.relay.receive(client.link, JSON.stringify(extra));
      return;
    }
    f.relay.receive(
      client.link,
      JSON.stringify({
        clientGen: f.state().clientGen,
        providerGen: f.state().providerGen,
        playbackEpoch: f.state().playbackEpoch,
        ...extra,
      }),
    );
  }
  function ack() {
    for (const injection of f.injected) {
      const e = injection.text as ExternalEnvelope;
      if (e.id?.startsWith('att_'))
        f.emit({
          type: 'injectAck',
          providerGen: f.state().providerGen,
          id: e.id,
          mode: injection.mode === 'silent' ? 'silent' : 'spoken',
        });
    }
  }
  function receipt(extra: Partial<PlaybackProgress> = {}) {
    const p: PlaybackProgress = {
      clientGen: f.state().clientGen,
      providerGen: f.state().providerGen,
      playbackEpoch: f.state().playbackEpoch,
      received: 100,
      rendered: 100,
      discarded: 0,
      concealed: 0,
      missing: 0,
      segment: 7,
      samplePosition: 100,
      positionConfidence: 'exact',
      status: 'uncertain',
      state: 'running',
      evidence: {
        attribution: 'observed',
        endConfirmed: true,
        deviceKnown: true,
        uninterrupted: true,
      },
      ...extra,
    };
    control({ type: 'receipt', progress: p });
  }
  return {
    ...f,
    attention,
    messages,
    delivery,
    inputs,
    client,
    control,
    ack,
    receipt,
    finish() {
      delivery.close();
      messages.close();
      inputs.close();
      f.done();
    },
  };
}
const notice = { text: 'All tests passed', sender: 'worker', priority: 'pause' } as const;
for (const reason of ['speech', 'manual'] as const) {
  test(`${reason} clear stops result redelivery and excludes it from later voice refresh`, () => {
    const f = setup();
    try {
      const message = f.messages.notify(notice);
      f.time.advance(500);
      f.ack();
      f.time.advance(15000);
      f.output();
      f.control({
        type: 'clear',
        playbackEpoch: f.state().playbackEpoch + 1,
        rendered: 0,
        discarded: 0,
        reason,
      });
      f.emit({
        type: 'transcript',
        providerGen: f.state().providerGen,
        role: 'user',
        text: 'Stop.',
      });
      f.time.advance(60000);
      expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
      // Unknown hearing already blocks a retry; the stop also suppresses later attempts.
      expect(voiceSnapshot(f.store, f.state().id).messages).toEqual([]);
      expect(f.messages.get(message.message.id).message.state).toBe('uncertain');
      expect(
        f.store.conversations.history(f.state().id).some((e) => e.messageId === message.message.id),
      ).toBe(true);
    } finally {
      f.finish();
    }
  });
}
test('an unconfirmed speech clear remains uncertain without automatic retry', () => {
  const f = setup();
  try {
    const message = f.messages.notify(notice);
    f.time.advance(500);
    f.output();
    f.control({
      type: 'clear',
      playbackEpoch: f.state().playbackEpoch + 1,
      rendered: 0,
      discarded: 0,
      reason: 'speech',
    });
    expect(f.messages.get(message.message.id).message.state).toBe('uncertain');
    f.control({ type: 'interruption_released' });
    f.time.advance(2500);
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'user',
      text: 'A later question.',
    });
    f.time.advance(60000);
    expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
    expect(voiceSnapshot(f.store, f.state().id).messages).toHaveLength(0);
  } finally {
    f.finish();
  }
});
test('a late transcript confirms result interruption despite residual audio and a long user sentence', () => {
  const f = setup();
  try {
    const message = f.messages.notify(notice);
    f.time.advance(500);
    f.output();
    f.control({ type: 'activity', speaking: true, probability: 1, time: 0 });
    f.control({
      type: 'clear',
      playbackEpoch: f.state().playbackEpoch + 1,
      rendered: 0,
      discarded: 0,
      reason: 'speech',
    });
    f.output();
    f.time.advance(3000);
    f.control({ type: 'activity', speaking: false, probability: 0, time: 3000 });
    f.time.advance(500);
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'user',
      text: 'A new request.',
    });
    f.time.advance(30000);
    expect(voiceSnapshot(f.store, f.state().id).messages).toEqual([]);
    expect(f.messages.get(message.message.id).attempts[0]?.data).toMatchObject({
      interruptionReason: 'speech',
    });
  } finally {
    f.finish();
  }
});
test('an expired pending stop cannot be confirmed by a later turn, while hearing remains unknown', () => {
  const f = setup();
  try {
    const message = f.messages.notify(notice);
    f.time.advance(500);
    f.output();
    f.control({
      type: 'clear',
      playbackEpoch: f.state().playbackEpoch + 1,
      rendered: 0,
      discarded: 0,
      reason: 'speech',
    });
    f.time.advance(8000);
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'user',
      text: 'An ordinary turn.',
    });
    expect(voiceSnapshot(f.store, f.state().id).messages).toHaveLength(0);
    for (const attempt of f.messages.get(message.message.id).attempts)
      expect(attempt.data).not.toHaveProperty('interruptionReason');
  } finally {
    f.finish();
  }
});
const proof: DeliveryEvidence = {
  accepted: true,
  attribution: 'observed',
  endConfirmed: true,
  deviceKnown: true,
  uninterrupted: true,
  segment: 7,
  start: 0,
  end: 100,
  rendered: 100,
};

test('notify during output waits for a pause; only fully attributed fake playback becomes heard', () => {
  const f = setup();
  f.emit({
    type: 'audio',
    providerGen: f.state().providerGen,
    segment: 1,
    position: 0,
    audio: '6APoAw==',
    attribution: 'unknown',
  });
  const message = f.messages.notify(notice);
  f.time.advance(1000);
  expect(f.injected).toEqual([]);
  f.control({ type: 'diagnostic', time: 0, queueSamples: 0 });
  f.time.advance(500);
  expect(f.injected.length).toBeGreaterThan(0);
  const attempt = f.messages.get(message.message.id).attempts[0]!;
  f.ack();
  f.receipt();
  expect(f.messages.get(message.message.id).message.state).toBe('queued');
  f.emit({
    type: 'audio',
    providerGen: f.state().providerGen,
    segment: 7,
    position: 0,
    audio: btoa('\0'.repeat(200)),
    attribution: 'unknown',
  });
  expect(
    f.store
      .events(0)
      .filter((event) => event.type === 'playback.received')
      .at(-1)?.data,
  ).toMatchObject({ segment: 7, samples: 100 });
  f.emit({
    type: 'deliveryEvidence',
    providerGen: f.state().providerGen,
    attemptId: attempt.id,
    evidence: proof,
  });
  f.receipt();
  expect(f.messages.get(message.message.id).message.state).toBe('heard');
  expect(f.live.progress).toHaveLength(2);
  f.finish();
});
test('GPT-Live-shaped receipts and append acks remain uncertain without retry or claiming heard', () => {
  const f = setup();
  const message = f.messages.notify(notice);
  f.time.advance(500);
  f.ack();
  f.output();
  f.receipt({
    evidence: {
      attribution: 'unknown',
      endConfirmed: false,
      deviceKnown: false,
      uninterrupted: true,
    },
  });
  // The quiet source samples are audible under the new conservative floor.
  // An unknown receipt alone does not establish that playback has ended.
  f.control({ type: 'media_output', time: 600, playing: false });
  f.time.advance(30000);
  expect(f.messages.get(message.message.id).message.state).toBe('uncertain');
  expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
  f.finish();
});
test('now clears local playback and increments its epoch; silent appends never speak', () => {
  const f = setup();
  f.time.advance(500);
  const old = f.messages.notify(notice);
  f.time.advance(500);
  const epoch = f.state().playbackEpoch;
  f.messages.notify({ ...notice, priority: 'now', text: 'urgent' });
  expect(f.state().playbackEpoch).toBe(epoch + 1);
  expect(f.messages.get(old.message.id).attempts[0]!.state).toBe('interrupted');
  expect(f.client.controls().at(-1)).toMatchObject({ reason: 'provider_generation' });
  f.finish();
  const silent = setup();
  const message = silent.messages.notify({ ...notice, priority: 'silent' });
  expect(silent.injected.every((part) => part.mode === 'silent')).toBe(true);
  silent.ack();
  expect(silent.messages.get(message.message.id).message.state).toBe('context_accepted');
  silent.finish();
});
test('clear and disconnect grace expiration requeue in-flight deliveries; stale evidence is fenced', () => {
  const f = setup();
  const message = f.messages.notify(notice);
  f.time.advance(500);
  f.control({
    type: 'clear',
    playbackEpoch: f.state().playbackEpoch + 1,
    rendered: 0,
    discarded: 100,
    reason: 'manual',
  });
  expect(f.messages.get(message.message.id).attempts[0]!.state).toBe('interrupted');
  f.time.advance(1000);
  f.relay.detach(f.client.link);
  f.time.advance(5001);
  expect(f.messages.get(message.message.id).attempts.every((a) => a.state === 'interrupted')).toBe(
    true,
  );
  f.finish();
});
test('split external quotes preserve all text within append limits and cannot invoke tools', () => {
  const f = setup();
  const text = 'bash("delete"); ö '.repeat(400);
  const message = f.messages.notify({ ...notice, sender: 'a'.repeat(200), text });
  f.time.advance(500);
  expect(f.injected.length).toBeGreaterThan(10);
  const envelopes = f.injected.map((part) => part.text as ExternalEnvelope);
  for (const envelope of envelopes)
    expect(
      new TextEncoder().encode(JSON.stringify({ external: envelope })).length,
    ).toBeLessThanOrEqual(500);
  expect(JSON.parse(envelopes.map((e) => e.text).join(''))).toMatchObject({
    quote: text,
    messageId: message.message.id,
  });
  expect(f.store.calls(f.state().id)).toEqual([]);
  // Wrong correlation and stale generation acknowledgements cannot finish an attempt.
  f.emit({
    type: 'injectAck',
    providerGen: f.state().providerGen - 1,
    id: envelopes[0]!.id,
    mode: 'spoken',
  });
  f.emit({ type: 'injectAck', providerGen: f.state().providerGen, id: 'foreign', mode: 'spoken' });
  expect(f.messages.get(message.message.id).attempts[0]!.state).toBe('pending');
  f.finish();
});
test('injection failure is visible and does not lose the message or create a delivery loop', () => {
  const f = setup();
  f.live.inject = () => {
    throw new Error('injection failed');
  };
  const message = f.messages.notify(notice);
  f.time.advance(500);
  expect(f.messages.get(message.message.id).message.state).toBe('uncertain');
  f.time.advance(1000);
  expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
  f.finish();
});
