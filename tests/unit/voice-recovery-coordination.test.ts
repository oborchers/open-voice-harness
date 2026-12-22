import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import type { LiveEvent } from '@ovh/core/contracts';
import { VoiceAnswerFollowup } from '../../packages/server/src/ingress/voice-answer-followup';
import { VoiceReplyWatchdog } from '../../packages/server/src/ingress/voice-reply-watchdog';
import { messagesFixture } from './messages-fixture';

function setup() {
  const f = messagesFixture();
  const live = new FakeLive();
  const profile = effectiveConfig([], false).values.profile;
  const injected: unknown[] = [];
  const steering: unknown[] = [];
  live.inject = (input) => {
    injected.push(input);
  };
  Object.defineProperty(live, 'steer', {
    value: (input: unknown) => {
      steering.push(input);
      return true;
    },
  });
  const followup = new VoiceAnswerFollowup(
    { store: f.store, sessionId: f.sessionId, live, scheduler: f.scheduler, profile },
    () => false,
  );
  const watchdog = new VoiceReplyWatchdog({
    store: f.store,
    id: f.sessionId,
    live,
    scheduler: f.scheduler,
    instruction: profile.strings['reply_recovery'],
    state: () => ({ active: true, ready: true, away: false }),
  });
  const ask = (key = 'question') => {
    f.messages.ask({ sender: 'Worker', question: 'Red or blue?', idempotency_key: key });
    const delivery = f.delivery.take('pause')!;
    f.delivery.settle(delivery.attemptId, { outcome: 'accepted' });
    f.delivery.settle(delivery.attemptId, { outcome: 'ended' });
  };
  ask();
  const say = (role: 'user' | 'assistant' = 'user', text = 'Red') => {
    const event: LiveEvent = {
      type: 'transcript',
      providerGen: f.store.session(f.sessionId).providerGen,
      role,
      text,
    };
    watchdog.event(event);
    followup.event(event);
  };
  return {
    ...f,
    ask,
    live,
    profile,
    injected,
    steering,
    watchdog,
    followup,
    say,
    done() {
      followup.close();
      watchdog.reset();
      f.close();
    },
  };
}

test('the five-second question reminder prevents the eight-second reply recovery in the same turn', () => {
  const f = setup();
  try {
    f.watchdog.activity(true);
    f.say();
    f.watchdog.activity(false);
    f.time.advance(5000);
    expect(f.injected).toHaveLength(1);
    f.time.advance(3000);
    expect(f.steering).toEqual([]);
    f.say();
    f.time.advance(10000);
    expect(f.injected).toHaveLength(1);
    expect(f.steering).toEqual([]);
    f.ask('second');
    f.watchdog.activity(true);
    f.say();
    f.watchdog.activity(false);
    f.time.advance(8000);
    expect(f.injected).toHaveLength(2);
    expect(f.steering).toEqual([]);
  } finally {
    f.done();
  }
});

test('reply recovery also prevents a later question reminder for the same unanswered input', () => {
  const f = setup();
  try {
    const instruction = f.profile.strings['answer_followup_instructions']!;
    f.profile.strings['answer_followup_instructions'] = '';
    f.say();
    f.time.advance(8000);
    expect(f.steering).toHaveLength(1);
    f.profile.strings['answer_followup_instructions'] = instruction;
    f.say();
    f.time.advance(10000);
    expect(f.injected).toEqual([]);
    expect(f.steering).toHaveLength(1);
    f.watchdog.activity(true);
    f.say();
    f.watchdog.activity(false);
    f.time.advance(8000);
    expect(f.injected).toHaveLength(1);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('pending provider work suppresses the question reminder, not the reply reminder', () => {
  const f = setup();
  try {
    Object.defineProperty(f.live, 'immediateWork', { value: true });
    f.say();
    f.time.advance(10000);
    expect(f.injected).toEqual([]);
    expect(f.steering).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('a spoken promise without answer keeps the accepted question eligible after late user text', () => {
  const f = setup();
  try {
    f.say();
    f.say('assistant', 'I will send red back.');
    f.time.advance(1000);
    f.say('user', 'Red, please.');
    f.time.advance(4999);
    expect(f.injected).toEqual([]);
    f.time.advance(1);
    expect(f.injected).toHaveLength(1);
    expect(String(f.injected[0])).toContain('call answer now');
    expect(f.store.openRequests(f.sessionId)).toHaveLength(1);
    f.time.advance(8000);
    expect(f.steering).toEqual([]);
  } finally {
    f.done();
  }
});

test('a first user transcript after output begins still arms the question reminder', () => {
  const f = setup();
  try {
    f.say('assistant', 'I will send red back.');
    f.say('user', 'Red');
    f.say('user', 'Please return it.');
    f.time.advance(8000);
    expect(f.injected).toHaveLength(1);
    expect(f.steering).toEqual([]);
    expect(f.store.openRequests(f.sessionId)).toHaveLength(1);
  } finally {
    f.done();
  }
});
