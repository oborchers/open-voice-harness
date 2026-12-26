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
  f.output();
  const message = f.messages.notify(notice);
  f.time.advance(1000);
  expect(f.injected).toEqual([]);
  f.output(false);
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
  f.receipt();
  expect(f.store.events(0).filter((event) => event.type === 'playback.receipt')).toHaveLength(2);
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

test('an acknowledgement while the browser is away marks the handed-off notice read', () => {
  const f = setup();
  try {
    const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
    const message = f.messages.notify(notice);
    f.time.advance(500);
    f.relay.detach(f.client.link);
    f.time.advance(1500);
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

const unacknowledged = { ...gptLiveCapabilities, contextInjection: 'unacknowledged' } as const;
type Setup = ReturnType<typeof setup>;
function comeBack(f: Setup, dropNoticed: boolean) {
  const { resumeToken } = f.client.controls()[0]!;
  if (dropNoticed) {
    f.relay.detach(f.client.link);
    f.time.advance(1500);
  }
  const next = f.newClient();
  f.hello(next, { resumeToken });
  // As the page does once it can play: the cut-off answer goes on first.
  const { clientGen, providerGen, playbackEpoch } = f.state();
  f.relay.receive(
    next.link,
    JSON.stringify({ type: 'audio_running', clientGen, providerGen, playbackEpoch }),
  );
}
const spokenEnvelopes = (f: Setup) =>
  f.injected.filter((part) => part.mode === 'spoken' && typeof part.text !== 'string');
function sent(f: Setup, id: string) {
  f.emit({
    type: 'injectSent',
    providerGen: f.state().providerGen,
    ids: [id],
    mode: 'spoken',
  });
}
function speakNotice(f: Setup) {
  f.output();
  f.output(false);
}

const waits = {
  'the model answers': (f: Setup) => f.output(),
  'the caller speaks': (f: Setup) =>
    f.control({ type: 'activity', speaking: true, probability: 1, time: 0 }),
};
const drops = Object.entries(waits).flatMap(([waiting, busy]) =>
  [true, false].map((dropNoticed) => ({ waiting, busy, dropNoticed })),
);
for (const { waiting, busy, dropNoticed } of drops)
  test(`a notice never sent while ${waiting} is announced once after the browser returns, drop noticed: ${dropNoticed}`, () => {
    const f = setup(unacknowledged);
    try {
      // The adapter holds the notice back while someone is speaking.
      busy(f);
      const id = f.messages.notify(notice).message.id;
      const attempts = () => f.messages.get(id).attempts;
      expect(attempts()).toHaveLength(1);
      comeBack(f, dropNoticed);
      // The new provider first takes up the cut-off answer, then gets what waited.
      for (let waited = 0; attempts().length < 2 && waited < 20000; waited += 250)
        f.time.advance(250);
      expect(attempts().map(({ state }) => state)).toEqual(['interrupted', 'pending']);
      expect(attempts()[0]!.data).not.toHaveProperty('spoken');
      expect(JSON.stringify(f.store.events(0))).not.toContain('message_wake_unsupported');
      sent(f, attempts()[1]!.id);
      speakNotice(f);
      f.time.advance(60000);
      expect(attempts()).toHaveLength(2);
      expect(f.messages.get(id).message.state).toBe('accepted');
      expect(spokenEnvelopes(f).map(({ text }) => (text as ExternalEnvelope).id)).toEqual(
        attempts().map((attempt) => attempt.id),
      );
    } finally {
      f.finish();
    }
  });

test('a notice never sent when the provider ends the session is announced once by the next one', () => {
  const f = setup(unacknowledged);
  try {
    // A call that was in use recovers from a provider that ends on its own.
    for (const role of ['user', 'assistant'] as const)
      f.emit({ type: 'transcript', providerGen: f.state().providerGen, role, text: 'Hello.' });
    waits['the caller speaks'](f);
    const id = f.messages.notify(notice).message.id;
    const attempts = () => f.messages.get(id).attempts;
    f.emit({ type: 'closed', providerGen: f.state().providerGen, reason: 'transport_closed' });
    for (let waited = 0; attempts().length < 2 && waited < 20000; waited += 250)
      f.time.advance(250);
    expect(attempts().map(({ state }) => state)).toEqual(['interrupted', 'pending']);
    expect(attempts()[0]!.data).not.toHaveProperty('spoken');
    expect(attempts()[1]!.data.providerGen).toBeGreaterThan(attempts()[0]!.data.providerGen);
  } finally {
    f.finish();
  }
});

test('hanging up hands a never sent message from between calls to the closing provider once', () => {
  const f = setup(unacknowledged);
  try {
    f.control({ type: 'finish' });
    const id = f.messages.notify(notice).message.id;
    const next = f.newClient();
    f.hello(next, { newStart: true });
    f.time.advance(500);
    expect(f.messages.get(id).attempts).toHaveLength(1);
    const { clientGen, providerGen, playbackEpoch } = f.state();
    f.relay.receive(
      next.link,
      JSON.stringify({ type: 'finish', clientGen, providerGen, playbackEpoch }),
    );
    expect(f.messages.get(id).attempts.map(({ state }) => state)).toEqual(['interrupted']);
  } finally {
    f.finish();
  }
});

test('hanging up with a notice that was never sent hands nothing to the closing provider', () => {
  const f = setup(unacknowledged);
  try {
    f.output();
    const id = f.messages.notify(notice).message.id;
    f.control({ type: 'finish' });
    expect(f.messages.get(id).attempts).toHaveLength(1);
    expect(spokenEnvelopes(f)).toHaveLength(1);
    expect(f.messages.get(id).message.state).toBe('queued');
  } finally {
    f.finish();
  }
});

const handedOver = [
  { name: 'sent without acknowledgements', capabilities: unacknowledged, step: sent },
  { name: 'handed to GPT-Live', capabilities: gptLiveCapabilities, step: () => {} },
  { name: 'accepted by GPT-Live', capabilities: gptLiveCapabilities, step: (f: Setup) => f.ack() },
];
for (const { name, capabilities, step } of handedOver)
  for (const dropNoticed of [true, false])
    test(`a notice ${name} is not repeated after the browser returns, drop noticed: ${dropNoticed}`, () => {
      const f = setup(capabilities);
      try {
        f.output();
        const id = f.messages.notify({ ...notice, priority: 'now' }).message.id;
        f.time.advance(500);
        const attempt = f.messages.get(id).attempts[0]!.id;
        step(f, attempt);
        comeBack(f, dropNoticed);
        f.time.advance(60000);
        expect(f.messages.get(id).attempts).toHaveLength(1);
        expect(spokenEnvelopes(f)).toHaveLength(1);
      } finally {
        f.finish();
      }
    });
