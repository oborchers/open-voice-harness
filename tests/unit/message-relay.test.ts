import { expect, test } from 'bun:test';
import { MessageDelivery, Messages, OperatorInbox, PendingInputs, StateAttention } from '@ovh/core';
import type { ExternalEnvelope, LiveCapabilities, PlaybackProgress } from '@ovh/core/contracts';
import { fixture } from './relay.test';
import { gptLiveCapabilities } from '@ovh/live';
import { voiceSnapshot } from '../../packages/server/src/ingress/voice-context';

function setup(capabilities: LiveCapabilities = gptLiveCapabilities) {
  const attention: StateAttention = new StateAttention((): { count: number; summary: string } => ({
    count: messages?.list().filter((v) => v.message.state === 'queued').length ?? 0,
    summary: '',
  }));
  const f = fixture({ idle: { policy: 'active' } }, attention, capabilities);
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
    newClient: f.client,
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
test('a pending ask reaches Live as a delivery and only as a reference in the silent brief', () => {
  const f = setup();
  try {
    const question = 'Which branch should I use?';
    const ask = f.messages.ask({ question, sender: 'worker', idempotency_key: 'branch' });
    const snapshot = voiceSnapshot(f.store, f.state().id);
    expect(JSON.stringify(snapshot)).not.toContain(question);
    expect(JSON.stringify(snapshot)).toContain(ask.details.requestId!);
    f.time.advance(500);
    const deliveries = f.injected.filter((part) =>
      (part.text as ExternalEnvelope).text?.includes(question),
    );
    expect(deliveries.map((part) => part.mode)).toEqual(['spoken']);
    expect(JSON.stringify(voiceSnapshot(f.store, f.state().id))).not.toContain(question);
  } finally {
    f.finish();
  }
});
for (const kind of ['ask', 'notify'] as const)
  test(`a speech-interrupted ${kind} gets one new attempt after the next pause`, () => {
    const f = setup();
    try {
      const view =
        kind === 'notify'
          ? f.messages.notify(notice)
          : f.messages.ask({
              question: 'Which branch?',
              sender: 'worker',
              idempotency_key: 'retry',
            });
      const attempts = () => f.messages.get(view.message.id).attempts;
      for (let count = 1; count <= 2; count++) {
        f.time.advance(500);
        expect(attempts()).toHaveLength(count);
        f.ack();
        f.output();
        f.control({ type: 'activity', speaking: true, probability: 1, time: count * 1500 });
        f.control({
          type: 'clear',
          playbackEpoch: f.state().playbackEpoch + 1,
          rendered: 0,
          discarded: 0,
          reason: 'speech',
        });
        f.emit({
          type: 'transcript',
          providerGen: f.state().providerGen,
          role: 'user',
          text: 'One moment.',
        });
        f.time.advance(1000);
        expect(attempts()).toHaveLength(count);
        expect(attempts().at(-1)).toMatchObject({
          state: 'interrupted',
          data: { interruptionReason: 'speech' },
        });
        f.control({ type: 'activity', speaking: false, probability: 0, time: count * 1500 + 1000 });
      }
      f.time.advance(60000);
      expect(attempts()).toHaveLength(2);
      expect(
        f.injected.filter((part) => part.mode === 'spoken' && typeof part.text !== 'string'),
      ).toHaveLength(2);
      expect(
        f.store.events(0).filter((event) => event.type === 'live.answer_followup'),
      ).toHaveLength(kind === 'ask' ? 1 : 0);
      expect(f.messages.get(view.message.id).message.state).toBe('queued');
    } finally {
      f.finish();
    }
  });
test('a manual clear stops result redelivery and excludes it from later voice refresh', () => {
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
      reason: 'manual',
    });
    f.emit({
      type: 'transcript',
      providerGen: f.state().providerGen,
      role: 'user',
      text: 'Stop.',
    });
    f.time.advance(60000);
    expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
    // The stop suppresses later attempts.
    expect(voiceSnapshot(f.store, f.state().id).messages).toEqual([]);
    expect(f.messages.get(message.message.id).message.state).toBe('queued');
    expect(
      f.store.conversations.history(f.state().id).some((e) => e.messageId === message.message.id),
    ).toBe(true);
  } finally {
    f.finish();
  }
});
test('an unconfirmed speech clear is not repeated in the same call', () => {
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
    expect(f.messages.get(message.message.id).attempts[0]).toMatchObject({
      state: 'interrupted',
      data: { spoken: true },
    });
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
    expect(JSON.stringify(voiceSnapshot(f.store, f.state().id))).not.toContain(notice.text);
    expect(f.messages.get(message.message.id).attempts[0]?.data).toMatchObject({
      interruptionReason: 'speech',
    });
  } finally {
    f.finish();
  }
});
test('an expired pending stop cannot be confirmed by a later turn', () => {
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
test('deferred questions stay visible as references after an accepted attempt and on a new call', () => {
  const f = setup();
  try {
    const question = 'Which branch?';
    const view = f.messages.ask({ question, sender: 'worker', idempotency_key: 'heard' });
    const id = view.message.id;
    f.time.advance(500);
    f.ack();
    f.output();
    f.control({ type: 'media_output', time: 600, playing: true });
    f.control({ type: 'media_output', time: 1200, playing: false });
    expect(f.messages.get(id).message.state).toBe('accepted');
    expect(f.delivery.defer(id)).toEqual({ deferred: 1 });
    const snapshot = () => {
      const state = voiceSnapshot(f.store, f.state().id);
      expect(state.messages).toContainEqual({ id, state: 'deferred' });
      expect(JSON.stringify(state)).not.toContain(question);
    };
    snapshot();
    f.hello(f.newClient(), { newStart: true });
    snapshot();
    f.time.advance(60000);
    expect(f.messages.get(id).attempts).toHaveLength(1);
  } finally {
    f.finish();
  }
});

test('unacknowledged Live delivery still hands a spoken notification to the provider', () => {
  const f = setup({ ...gptLiveCapabilities, contextInjection: 'unacknowledged' });
  try {
    f.control({ type: 'activity', speaking: true, probability: 1, time: 0 });
    const view = f.messages.notify(notice);
    const id = view.message.id;
    const attempt = f.messages.get(id).attempts[0]!;
    expect(f.injected.at(-1)).toMatchObject({ text: { id: attempt.id }, mode: 'spoken' });
    f.emit({
      type: 'injectSent',
      providerGen: f.state().providerGen,
      ids: [attempt.id],
      mode: 'spoken',
    });
    expect(f.messages.get(id)).toMatchObject({
      message: { state: 'queued' },
      attempts: [{ state: 'pending', data: { accepted: true } }],
    });
    f.emit({ type: 'outputEnded', providerGen: f.state().providerGen, observation: 'observed' });
    expect(f.messages.get(id).message.state).toBe('accepted');
    f.time.advance(60000);
    expect(f.messages.get(id).attempts).toHaveLength(1);
  } finally {
    f.finish();
  }
});

test('notify during output waits for a pause; the acknowledgement and the end of output complete it', () => {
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
  f.ack();
  f.receipt();
  // Playback receipts prove nothing about delivery: the item waits for its output to end.
  expect(f.messages.get(message.message.id).message.state).toBe('queued');
  expect(f.messages.get(message.message.id).attempts[0]).toMatchObject({
    state: 'pending',
    data: { accepted: true },
  });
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
  f.receipt();
  expect(f.live.progress).toHaveLength(2);
  f.control({ type: 'media_output', time: 600, playing: true });
  f.control({ type: 'media_output', time: 1200, playing: false });
  expect(f.messages.get(message.message.id).message.state).toBe('accepted');
  f.finish();
});
test('GPT-Live-shaped receipts and append acks accept the item once and never repeat it', () => {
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
  f.time.advance(30000);
  expect(f.messages.get(message.message.id).attempts[0]?.state).toBe('pending');
  f.control({ type: 'media_output', time: 600, playing: true });
  f.control({ type: 'media_output', time: 1200, playing: false });
  expect(f.messages.get(message.message.id).message.state).toBe('accepted');
  expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
  f.finish();
});
test('now clears local playback and increments its epoch; silent appends never speak', () => {
  const f = setup();
  f.time.advance(500);
  const old = f.messages.notify(notice);
  f.output();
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
  expect(silent.messages.get(message.message.id).message.state).toBe('accepted');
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
test('the relay leaves external quotes intact for the adapter and cannot invoke tools', () => {
  const f = setup();
  const text = 'bash("delete"); ö '.repeat(400);
  const message = f.messages.notify({ ...notice, sender: 'a'.repeat(200), text });
  f.time.advance(500);
  expect(f.injected).toHaveLength(1);
  const envelopes = f.injected.map((part) => part.text as ExternalEnvelope);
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
  expect(f.messages.get(message.message.id).message.state).toBe('queued');
  expect(f.messages.get(message.message.id).attempts[0]).toMatchObject({
    state: 'interrupted',
    data: { spoken: true },
  });
  f.time.advance(1000);
  expect(f.messages.get(message.message.id).attempts).toHaveLength(1);
  f.finish();
});

test('the relay marks a handed-off notice read when the model acknowledges it, not on audio', () => {
  const f = setup();
  try {
    const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
    const message = f.messages.notify(notice);
    f.time.advance(500);
    expect(inbox.detail(message.message.id, 0)?.item.readState).toBe('unread');
    f.output();
    expect(inbox.detail(message.message.id, 0)?.item.readState).toBe('unread');
    f.ack();
    expect(inbox.detail(message.message.id, 0)?.item.readState).toBe('read');
    const detail = inbox.detail(message.message.id, 0)?.item;
    expect(detail?.kind === 'notice' && detail.delivery).toBe('accepted');
    f.control({ type: 'media_output', time: 600, playing: true });
    f.control({ type: 'media_output', time: 1200, playing: false });
    expect(f.messages.get(message.message.id).attempts[0]?.state).toBe('accepted');
  } finally {
    f.finish();
  }
});

test('a browser resume in the same call retains the handed-off revision for model reads', () => {
  const f = setup();
  try {
    const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
    const message = f.messages.notify(notice);
    f.time.advance(500);
    const token = f.client.controls()[0]!.resumeToken;
    const providerGen = f.state().providerGen;
    f.relay.detach(f.client.link);
    f.time.advance(1500);
    f.hello(f.newClient(), { resumeToken: token });
    expect(f.state().providerGen).toBe(providerGen);
    expect(inbox.detail(message.message.id, 0)?.item.readState).toBe('unread');
    f.ack();
    expect(inbox.detail(message.message.id, 0)?.item.readState).toBe('read');
    expect(f.messages.get(message.message.id).attempts[0]).toMatchObject({
      state: 'accepted',
      data: { accepted: true },
    });
    expect(f.messages.get(message.message.id).message.state).toBe('accepted');
  } finally {
    f.finish();
  }
});
