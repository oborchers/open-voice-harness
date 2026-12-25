import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { AudioControl } from '@ovh/core/contracts';
import { VoiceContinuation } from '../../packages/server/src/ingress/voice-continuation';
import { harness } from './helpers';
import { virtualTime } from './time';

/** One continuation behind a call whose provider session the test replaces. */
function fixture() {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const id = store.create('/test').id;
  const state = { ready: true };
  const asked: (() => boolean)[] = [];
  const continuation = new VoiceContinuation({
    store,
    id,
    enabled: true,
    profile: effectiveConfig([], false).values.profile,
    scheduler: time.scheduler,
    ready: () => state.ready,
    ask: (_line, _gap, admit) => asked.push(admit),
  });
  const generation = () => store.session(id).providerGen;
  const control = (value: object) =>
    continuation.control({
      clientGen: 1,
      providerGen: generation(),
      playbackEpoch: 1,
      ...value,
    } as AudioControl);
  const say = (role: 'user' | 'assistant') =>
    continuation.event({
      type: 'transcript',
      providerGen: generation(),
      role,
      text: 'Words',
    });
  return {
    asked,
    state,
    time,
    continuation,
    control,
    say,
    speaking: () => control({ type: 'media_output', playing: true, time: 0 }),
    /** The connection is lost and a new provider session takes its place. */
    drop() {
      continuation.lost();
      store.connect(id, 'provider', 'audio');
    },
    heard: () => control({ type: 'audio_running' }),
  };
}

test('words that follow the sound of the caller take the place of the continuation', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.control({ type: 'activity', speaking: true });
  f.heard();
  f.control({ type: 'activity', speaking: false });
  expect(f.asked).toEqual([]);
  f.say('user');
  f.time.advance(2000);
  expect(f.asked).toEqual([]);
});

test('a noise without words only delays the continuation', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.control({ type: 'activity', speaking: true });
  f.heard();
  f.control({ type: 'activity', speaking: false });
  f.time.advance(1400);
  expect(f.asked).toEqual([]);
  f.time.advance(200);
  expect(f.asked).toHaveLength(1);
});

test('an audio disturbance before the drop keeps what it cut off', () => {
  const f = fixture();
  f.speaking();
  f.control({ type: 'clear', reason: 'device' });
  f.time.advance(5000);
  f.drop();
  f.heard();
  expect(f.asked).toHaveLength(1);
});

test('an answer that plays again after the disturbance can end in quiet', () => {
  const f = fixture();
  f.speaking();
  f.control({ type: 'clear', reason: 'device' });
  f.speaking();
  f.control({ type: 'media_output', playing: false, time: 0 });
  f.time.advance(5000);
  f.drop();
  f.heard();
  expect(f.asked).toEqual([]);
});

test('an answer that nobody could hear does not replace the continuation', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.say('assistant');
  f.heard();
  expect(f.asked).toHaveLength(1);
});

test('an answer that the caller hears replaces a continuation that still waits', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.control({ type: 'activity', speaking: true });
  f.heard();
  f.say('assistant');
  f.control({ type: 'activity', speaking: false });
  f.time.advance(2000);
  expect(f.asked).toEqual([]);
});

test('a provider that reattaches is asked once it is ready again', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.state.ready = false;
  f.heard();
  expect(f.asked).toEqual([]);
  f.state.ready = true;
  f.continuation.askWhenHeard();
  f.continuation.askWhenHeard();
  expect(f.asked).toHaveLength(1);
});

test('a request that was never heard is owed again after the next drop', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.heard();
  f.time.advance(60_000);
  f.drop();
  f.heard();
  expect(f.asked).toHaveLength(2);
  expect(f.asked[0]!()).toBe(false);
  expect(f.asked[1]!()).toBe(true);
});
