import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import type { AudioControl, LiveEvent } from '@ovh/core/contracts';
import { VoiceContinuation } from '../../packages/server/src/ingress/voice-continuation';
import { harness } from './helpers';
import { virtualTime } from './time';

/** One continuation behind a call whose provider session the test replaces. */
function fixture() {
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const id = store.create('/test').id;
  const state = { ready: true, takes: true };
  const asked: (() => boolean)[] = [];
  const lines: string[] = [];
  const continuation = new VoiceContinuation({
    store,
    id,
    profile: effectiveConfig([], false).values.profile,
    scheduler: time.scheduler,
    ready: () => state.ready,
    ask: (line, _gap, admit) => {
      if (!state.takes) return false;
      lines.push(line);
      return asked.push(admit) > 0;
    },
  });
  const generation = () => store.session(id).providerGen;
  const control = (value: object) =>
    continuation.control({
      clientGen: 1,
      providerGen: generation(),
      playbackEpoch: 1,
      ...value,
    } as AudioControl);
  const say = (role: 'user' | 'assistant', text = 'Words') =>
    continuation.event({
      type: 'transcript',
      providerGen: generation(),
      role,
      text,
    });
  return {
    asked,
    lines,
    state,
    time,
    continuation,
    control,
    say,
    /** The sound of what has arrived by now plays on, further than the text runs ahead of it. */
    speaking() {
      time.advance(2000);
      control({ type: 'media_output', playing: true, time: 0 });
    },
    /** The page reports that it plays, at once. */
    playing: () => control({ type: 'media_output', playing: true, time: 0 }),
    /** What the provider says about its own answer. */
    report: (type: 'outputStarted' | 'outputEnded' | 'outputInterrupted') =>
      continuation.event({ type, providerGen: generation() } as LiveEvent),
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

test('a request that the provider does not take is owed and holds nothing back', () => {
  const f = fixture();
  f.speaking();
  f.drop();
  f.state.takes = false;
  f.heard();
  expect(f.continuation.holding()).toBe(false);
  f.state.takes = true;
  f.continuation.askWhenHeard();
  expect(f.asked).toHaveLength(1);
  expect(f.continuation.holding()).toBe(true);
});

test.each(['outputEnded', 'outputInterrupted'] as const)(
  '%s reported after the silence leaves a quiet moment too',
  (type) => {
    const f = fixture();
    f.speaking();
    f.control({ type: 'media_output', playing: false, time: 0 });
    f.report(type);
    f.time.advance(500);
    f.drop();
    f.heard();
    expect(f.asked).toEqual([]);
  },
);

/** Gemini sends nothing in its pauses, so only its report tells an ended answer from a lost one. */
test.each([
  ['outputEnded', 0],
  ['outputInterrupted', 0],
  [undefined, 1],
] as const)('silence after %s asks %d times', (type, times) => {
  const f = fixture();
  f.speaking();
  if (type) f.report(type);
  f.control({ type: 'media_output', playing: false, time: 0 });
  f.control({ type: 'webrtc_stats', receiveBitrate: 0, time: 0 });
  f.time.advance(5000);
  f.control({ type: 'webrtc_stats', receiveBitrate: 0, time: 0 });
  f.drop();
  f.heard();
  expect(f.asked).toHaveLength(times);
});

test('an end reported before the sound is heard still counts', () => {
  const f = fixture();
  f.report('outputEnded');
  f.speaking();
  f.control({ type: 'media_output', playing: false, time: 0 });
  f.control({ type: 'webrtc_stats', receiveBitrate: 0, time: 0 });
  f.time.advance(5000);
  f.control({ type: 'webrtc_stats', receiveBitrate: 0, time: 0 });
  f.drop();
  f.heard();
  expect(f.asked).toEqual([]);
});

test('the next answer after a reported end can be cut off again', () => {
  const f = fixture();
  f.report('outputEnded');
  f.report('outputStarted');
  f.speaking();
  f.control({ type: 'media_output', playing: false, time: 0 });
  f.control({ type: 'webrtc_stats', receiveBitrate: 0, time: 0 });
  f.time.advance(5000);
  f.drop();
  f.heard();
  expect(f.asked).toHaveLength(1);
});

test('an answer that nobody heard to its end starts again at the running sentence', () => {
  const f = fixture();
  f.say('assistant', 'One is red. Two is ');
  f.speaking();
  f.time.advance(1000);
  // The radio is gone without a word, and the voice goes on until the server notices.
  for (const text of ['blue. ', 'Three costs 1.100 euros. ', 'And four']) f.say('assistant', text);
  f.time.advance(9000);
  f.drop();
  f.heard();
  expect(f.lines).toHaveLength(1);
  expect(f.lines[0]).toContain('starts with “Two is blue Three costs 1 100 euros”');
});

test('a sentence that arrived as a whole counts as unheard', () => {
  const f = fixture();
  f.say('assistant', 'One is red. Two is blue.');
  f.speaking();
  f.drop();
  f.heard();
  expect(f.lines[0]).toContain('starts with “Two is blue”');
});

test('a finished answer is not asked for again when only a question is open', () => {
  const f = fixture();
  f.say('assistant', 'One is red.');
  f.speaking();
  f.report('outputEnded');
  f.control({ type: 'media_output', playing: false, time: 0 });
  f.time.advance(5000);
  f.say('user');
  f.drop();
  f.heard();
  expect(f.lines).toHaveLength(1);
  expect(f.lines[0]).not.toContain('starts with');
  expect(f.lines[0]).not.toContain('{');
});

test('a second drop before the continuation was heard starts at the same sentence', () => {
  const f = fixture();
  f.say('assistant', 'One is red. Two is blue.');
  f.speaking();
  f.drop();
  f.heard();
  f.drop();
  f.heard();
  expect(f.lines).toHaveLength(2);
  expect(f.lines[1]).toBe(f.lines[0]);
});

test('a date does not count as the end of a sentence', () => {
  const f = fixture();
  f.say('assistant', 'Alles klar. Der Termin ist am 3. Januar um zehn Uhr.');
  f.speaking();
  f.drop();
  f.heard();
  expect(f.lines[0]).toContain('starts with “Der Termin ist am 3 Januar um zehn”');
});

test('a long answer keeps only its end', () => {
  const f = fixture();
  for (let number = 0; number < 2000; number++) f.say('assistant', `Sentence ${number} is over. `);
  f.speaking();
  f.drop();
  f.heard();
  expect(f.lines[0]).toContain('starts with “Sentence 1999 is over”');
});

test('two sentences that arrive without a space between them count as two', () => {
  const f = fixture();
  f.say('assistant', 'One is red.');
  f.say('assistant', 'Two is blue.');
  f.speaking();
  f.drop();
  f.heard();
  expect(f.lines[0]).toContain('your very next words are “Two is blue”');
});

test('a loss before any of the text was heard starts at the beginning', () => {
  const f = fixture();
  f.say('assistant', 'One is red. Two is blue.');
  f.playing();
  f.drop();
  f.heard();
  expect(f.lines[0]).toContain('starts with “One is red Two is blue”');
});

/**
 * When the text of each sentence arrived and when the network went, after the first sound. The
 * ends of sentences and the loss are those of recorded GPT-Live 1.2 runs, in which the text of the
 * fourth month had just arrived while its sound had barely begun (DR-2072).
 */
test.each([
  {
    pieces: [
      [0, 'Der erste Monat ist der Januar.'],
      [1400, ' Der zweite Monat ist der Februar.'],
      [3900, ' Der dritte Monat ist der März.'],
      // The sentences came without a space between them.
      [8450, 'Der vierte Monat ist der April'],
    ],
    lostAt: 8500,
    start: 'Der dritte Monat ist der März Der vierte',
  },
  {
    pieces: [
      [0, 'The first month is January.'],
      [800, ' The second month is February.'],
      [2600, ' The third month is March.'],
      [5800, ' The fourth month is April.'],
    ],
    lostAt: 5860,
    start: 'The third month is March The fourth month',
  },
] as const)(
  'a loss right after the fourth month arrived starts again at the third: $start',
  ({ pieces, lostAt, start }) => {
    const f = fixture();
    let now = 0;
    const at = (ms: number) => {
      f.time.advance(ms - now);
      now = ms;
    };
    for (const [ms, text] of pieces) {
      at(ms);
      f.say('assistant', text);
      f.playing();
    }
    at(lostAt);
    f.drop();
    f.heard();
    expect(f.lines[0]).toContain(`your very next words are “${start}”`);
  },
);
