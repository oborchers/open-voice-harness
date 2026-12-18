import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { ExternalEnvelope, ProfileText } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { VoiceRefresh } from '../../packages/server/src/ingress/voice-refresh';
import { messagesFixture } from './messages-fixture';

function setup(instruction?: string) {
  const f = messagesFixture();
  const live = new FakeLive();
  Object.defineProperty(live, 'capabilities', {
    value: { ...live.capabilities, contextInjection: 'acknowledged', toolMode: 'native' },
  });
  const injected: { text: ExternalEnvelope | ProfileText; mode: string }[] = [];
  live.inject = (text, mode) => {
    injected.push({ text, mode });
  };
  const profile = effectiveConfig([], false).values.profile;
  if (instruction !== undefined) profile.strings['answer_followup_instructions'] = instruction;
  const refresh = new VoiceRefresh(
    {
      store: f.store,
      sessionId: f.sessionId,
      live,
      scheduler: f.scheduler,
      profile,
    },
    () => false,
  );
  function ask(key = 'q') {
    const question = f.messages.ask({
      sender: 'Worker',
      question: 'Red or blue?',
      idempotency_key: key,
    });
    const delivery = f.delivery.take('pause')!;
    f.delivery.settle(delivery.attemptId, { outcome: 'accepted' });
    f.delivery.settle(delivery.attemptId, { outcome: 'uncertain' });
    return question;
  }
  const say = (text = 'Red') =>
    refresh.event({
      type: 'transcript',
      providerGen: f.store.session(f.sessionId).providerGen,
      role: 'user',
      text,
    });
  return {
    ...f,
    ask,
    live,
    injected,
    refresh,
    say,
    done() {
      refresh.close();
      f.close();
    },
  };
}

test('fake provider receives one correction after an unanswered turn, not an automatic answer', () => {
  const f = setup();
  try {
    const question = f.ask();
    f.say();
    f.refresh.event({
      type: 'transcript',
      providerGen: 0,
      role: 'assistant',
      text: 'I will send red back.',
    });
    f.time.advance(4999);
    expect(f.injected).toEqual([]);
    f.time.advance(1);
    expect(f.injected).toHaveLength(1);
    expect(f.injected[0]?.mode).toBe('spoken');
    expect(f.injected[0]?.text).toContain('ask_answer');
    expect(f.messages.get(question.message.id).message.state).toBe('uncertain');
    expect(f.store.calls(f.sessionId)).toEqual([]);
    f.time.advance(10000);
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('a timely answer or deferral prevents a correction', async () => {
  const f = setup();
  try {
    const question = f.ask();
    f.say();
    await f.messages.answerHere(question.message.id, 'Red');
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
    const other = f.ask('q2');
    f.say('Later');
    f.delivery.defer(other.message.id);
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
});

test('no question, empty transcript, disabled instruction and provider close never trigger', () => {
  for (const instruction of [undefined, '']) {
    const f = setup(instruction);
    try {
      f.say();
      f.time.advance(5000);
      expect(f.injected).toEqual([]);
      f.ask();
      f.say(' ');
      f.time.advance(5000);
      expect(f.injected).toEqual([]);
      f.say();
      if (instruction === undefined) f.refresh.close();
      f.time.advance(5000);
      expect(f.injected).toEqual([]);
    } finally {
      f.done();
    }
  }
});

test('new transcript fragments reset the deadline and new questions do not enter the old turn', () => {
  const f = setup();
  try {
    f.ask();
    f.say('My answer is');
    f.time.advance(4000);
    f.say('red');
    f.time.advance(4999);
    expect(f.injected).toEqual([]);
    f.time.advance(1);
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
  const other = setup();
  try {
    other.say();
    other.messages.ask({ sender: 'Worker', question: 'Which?', idempotency_key: 'new' });
    other.time.advance(5000);
    expect(other.injected).toEqual([]);
  } finally {
    other.done();
  }
});

test('an answer tool attempt cancels the reminder even when its outcome is unknown', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.store.recordEvent(f.sessionId, 'tool.requested', {
      name: 'ask_answer',
      input: { msg_id: f.messages.list()[0]!.message.id },
    });
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
});

test('a replaced provider and unsupported injection never receive a correction', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.store.connect(f.sessionId, 'provider');
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
    Object.defineProperty(f.live, 'capabilities', {
      value: { ...f.live.capabilities, contextInjection: 'unsupported' },
    });
    f.say();
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
});

test('an accepted question with uncertain playback is reminded once per provider generation', () => {
  const f = setup();
  try {
    const question = f.ask();
    expect(f.store.deliveryAttempts(f.sessionId, question.message.id)).toMatchObject([
      { state: 'uncertain', data: { accepted: true } },
    ]);
    f.say();
    f.time.advance(5000);
    expect(f.injected).toHaveLength(1);
    f.say('My answer is still red');
    f.time.advance(5000);
    expect(f.injected).toHaveLength(1);
    f.store.connect(f.sessionId, 'provider');
    f.refresh.event({ type: 'ready', providerGen: f.store.session(f.sessionId).providerGen });
    f.say();
    f.time.advance(5000);
    expect(f.injected).toHaveLength(2);
  } finally {
    f.done();
  }
});

test('queued questions without model acceptance and acceptance after the user turn do not trigger', () => {
  const f = setup();
  try {
    f.messages.ask({ sender: 'Worker', question: 'Not delivered', idempotency_key: 'q' });
    f.say();
    const delivery = f.delivery.take('pause')!;
    f.delivery.settle(delivery.attemptId, { outcome: 'accepted' });
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
});

test('a reminder waits for outputEnded without starting another deadline', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.refresh.event({ type: 'outputStarted', providerGen: 0, observation: 'observed' });
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
    f.refresh.event({ type: 'outputEnded', providerGen: 0, observation: 'observed' });
    expect(f.injected).toHaveLength(1);
    f.refresh.event({ type: 'outputEnded', providerGen: 0, observation: 'observed' });
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('browser output evidence also postpones GPT Live, which has no outputEnded event', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.store.recordEvent(f.sessionId, 'playback.media_output', { providerGen: 0, playing: true });
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
    f.store.recordEvent(f.sessionId, 'playback.media_output', { providerGen: 0, playing: false });
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('answering one question does not remove another question from the reminder', () => {
  const f = setup();
  try {
    const first = f.ask();
    const second = f.ask('second');
    f.say();
    f.store.recordEvent(f.sessionId, 'tool.requested', {
      name: 'ask_answer',
      input: { msg_id: first.message.id, answer: 'Red' },
    });
    f.time.advance(5000);
    expect(f.injected).toHaveLength(1);
    expect(f.injected[0]?.text).toContain(second.message.id);
    expect(f.injected[0]?.text).not.toContain(first.message.id);
  } finally {
    f.done();
  }
});

test('deferring all questions cancels their reminders and followup records the triggering user event', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.store.recordEvent(f.sessionId, 'tool.requested', {
      name: 'message_defer',
      input: { msg_id: null },
    });
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
    f.refresh.event({
      type: 'transcript',
      providerGen: 0,
      role: 'assistant',
      text: 'Next question',
    });
    f.ask('second');
    const userTranscriptAt = f.clock.now();
    f.refresh.event({
      type: 'transcript',
      providerGen: 0,
      role: 'user',
      text: 'Blue',
      providerEventId: 'input-blue',
    });
    f.time.advance(5000);
    expect(
      f.store.events(0).filter((event) => event.type === 'live.answer_followup'),
    ).toMatchObject([
      {
        data: {
          userTranscriptAt,
          userProviderEventId: 'input-blue',
          providerGen: 0,
          accepted: true,
        },
      },
    ]);
  } finally {
    f.done();
  }
});

test('lost browser output-stop evidence expires after twenty seconds', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.store.recordEvent(f.sessionId, 'playback.media_output', { providerGen: 0, playing: true });
    f.time.advance(19999);
    expect(f.injected).toEqual([]);
    f.time.advance(1);
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('new user speech clears a previous browser playback flag without waiting for its expiry', () => {
  const f = setup();
  try {
    f.ask();
    f.say();
    f.store.recordEvent(f.sessionId, 'playback.media_output', { providerGen: 0, playing: true });
    f.time.advance(4000);
    f.say('Red, please');
    f.time.advance(5000);
    expect(f.injected).toHaveLength(1);
  } finally {
    f.done();
  }
});
