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
  const say = (text = 'Red') =>
    refresh.event({
      type: 'transcript',
      providerGen: f.store.session(f.sessionId).providerGen,
      role: 'user',
      text,
    });
  return {
    ...f,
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
    const question = f.messages.ask({
      sender: 'Worker',
      question: 'Red or blue?',
      idempotency_key: 'q',
    });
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
    expect(f.messages.get(question.message.id).message.state).toBe('queued');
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
    const question = f.messages.ask({
      sender: 'Worker',
      question: 'Red or blue?',
      idempotency_key: 'q',
    });
    f.say();
    await f.messages.answerHere(question.message.id, 'Red');
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
    const other = f.messages.ask({ sender: 'Worker', question: 'Later?', idempotency_key: 'q2' });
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
      f.messages.ask({ sender: 'Worker', question: 'Which?', idempotency_key: 'q' });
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
    f.messages.ask({ sender: 'Worker', question: 'Which?', idempotency_key: 'q' });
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
    f.messages.ask({ sender: 'Worker', question: 'Which?', idempotency_key: 'q' });
    f.say();
    f.store.recordEvent(f.sessionId, 'tool.requested', { name: 'ask_answer' });
    f.time.advance(5000);
    expect(f.injected).toEqual([]);
  } finally {
    f.done();
  }
});

test('a replaced provider and unsupported injection never receive a correction', () => {
  const f = setup();
  try {
    f.messages.ask({ sender: 'Worker', question: 'Which?', idempotency_key: 'q' });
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
