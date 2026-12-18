import { expect, test } from 'bun:test';
import type { LiveEvent } from '@ovh/core/contracts';
import { voiceTurnRecovery } from '../../packages/server/src/ingress/voice-turn-recovery';
import { harness } from './helpers';

test('recovery claims belong to the same turn, conversation and provider generation', () => {
  const { store } = harness();
  try {
    const a = store.resume('/a');
    const b = store.resume('/b');
    const recovery = voiceTurnRecovery(store, a.id);
    expect(voiceTurnRecovery(store, a.id)).toBe(recovery);
    const user = (providerGen = 1): LiveEvent => ({
      type: 'transcript',
      providerGen,
      role: 'user',
      text: 'request',
    });
    const event = user();
    const turn = recovery.user(event)!;
    expect(recovery.user(event)).toBe(turn);
    expect(recovery.claim(turn)).toBe(true);
    expect(recovery.claim(turn)).toBe(false);
    expect(recovery.user(user())).toBe(turn);
    const other = voiceTurnRecovery(store, b.id);
    expect(other.claim(other.user(user())!)).toBe(true);
    recovery.activity(true);
    recovery.activity(true);
    recovery.activity(false);
    const next = recovery.user(user())!;
    expect(next).not.toBe(turn);
    expect(recovery.claim(turn)).toBe(false);
    expect(recovery.claim(next)).toBe(true);
    const replacement = recovery.user(user(2))!;
    expect(recovery.claim(replacement)).toBe(true);
  } finally {
    store.close();
  }
});

test('session timing permits new input after output and rejects a late tail of answered input', () => {
  const { store } = harness();
  try {
    const recovery = voiceTurnRecovery(store, store.resume('/a').id);
    const event: Extract<LiveEvent, { type: 'transcript' }> = {
      type: 'transcript',
      providerGen: 1,
      role: 'user',
      text: 'request',
      providerTiming: { startMs: 100, endMs: 200 },
    };
    const turn = recovery.user(event)!;
    recovery.output(400);
    recovery.output(300);
    expect(
      recovery.user({ ...event, providerTiming: { startMs: 150, endMs: 200 } }),
    ).toBeUndefined();
    const fresh = recovery.user({ ...event, providerTiming: { startMs: 500, endMs: 600 } })!;
    expect(fresh).not.toBe(turn);
    expect(recovery.claim(fresh)).toBe(true);
    expect(recovery.user({ ...event, role: 'assistant' })).toBeUndefined();
    expect(recovery.user({ ...event, text: '' })).toBeUndefined();
    recovery.reset();
    expect(recovery.claim(fresh)).toBe(false);
  } finally {
    store.close();
  }
});

test('answer reminders can read an answered turn without making a late fragment eligible for reply recovery', () => {
  const { store } = harness();
  try {
    const recovery = voiceTurnRecovery(store, store.resume('/a').id);
    const event: LiveEvent = { type: 'transcript', providerGen: 1, role: 'user', text: 'Red' };
    const turn = recovery.user(event)!;
    recovery.output();
    const late = { ...event, text: 'Red, please' };
    expect(recovery.user(late)).toBeUndefined();
    expect(recovery.user(late, { includeAnswered: true })).toBe(turn);
    expect(recovery.user(late)).toBeUndefined();
    expect(recovery.claim(turn)).toBe(true);
  } finally {
    store.close();
  }
});
