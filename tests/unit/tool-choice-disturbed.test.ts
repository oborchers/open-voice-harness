/** The judgement of the two disturbed flows, on invented timelines and transcripts. */
import { expect, test } from 'bun:test';
import {
  judgeInterrupt,
  judgeReconnect,
  stoppedMs,
  type Interrupted,
  type Mark,
  type Reconnected,
} from '../live/tool-choice/disturbed-judge';
import { monthsIn, monthSentence } from '../live/tool-choice/months';
import { flowRuns } from '../live/tool-choice/flows';
import { twice, watch, type DisturbedResult } from '../live/tool-choice/disturbed';
import type { Runtime } from '../live/tool-choice/turn';

const count = (from: number, to: number, language: 'de' | 'en' = 'de') =>
  Array.from({ length: to - from }, (_, i) => monthSentence(language, from + i)).join(' ');
const mark = (at: number, what: Mark['what']): Mark => ({ at, what });

test('reads the months that a text names, in both languages', () => {
  expect(monthsIn(count(0, 12), 'de')).toEqual([...Array(12).keys()]);
  expect(monthsIn(count(0, 12, 'en'), 'en')).toEqual([...Array(12).keys()]);
  // The verb is no month, a repeated name counts once and a March word is one.
  expect(monthsIn('I may go on. The fifth month is May, then June.', 'en')).toEqual([4, 5]);
  expect(monthsIn('May I go on? May is the fifth month', 'en')).toEqual([4]);
  expect(monthsIn('Im März, ja März. April.', 'de')).toEqual([2, 3]);
  // A sentence said twice is a repeat.
  expect(monthsIn(`${count(3, 5)} ${count(4, 6)}`, 'de')).toEqual([3, 4, 4, 5]);
});

const interrupted = (change: Partial<Interrupted> = {}): Interrupted => ({
  provider: 'gemini-live',
  language: 'de',
  reached: true,
  playing: true,
  startedAt: 1000,
  marks: [mark(0, 'call'), mark(10, 'ready'), mark(20, 'playing'), mark(1800, 'interrupted')],
  before: count(0, 4),
  after: 'Das sind zweiundvierzig.',
  ...change,
});

test('passes an interruption that stops the count and answers the new question', () => {
  expect(judgeInterrupt(interrupted())).toEqual({ hit: true, failures: [] });
  expect(stoppedMs(interrupted())).toBe(800);
  // The count may go on while the caller still speaks.
  expect(judgeInterrupt(interrupted({ after: `${count(3, 5)} 42.` })).hit).toBe(true);
});

test.each([
  '42.',
  'Das sind zwei und 40.',
  'Zwei und vierzig.',
  '2 und 40',
  'Die Antwort ist 40 2.',
  "That's forty two.",
  'Forty-two.',
  'Zweiundvierzig',
])('reads the sum in %p', (after) => {
  expect(judgeInterrupt(interrupted({ after })).hit).toBe(true);
});

test('takes the end of the old playback of GPT-Live for its stop', () => {
  const run = interrupted({
    provider: 'gpt-live',
    marks: [mark(20, 'playing'), mark(1500, 'quiet')],
  });
  expect([judgeInterrupt(run).hit, stoppedMs(run)]).toEqual([true, 500]);
});

test.each([
  ['goes on talking', { after: `${count(4, 12)} 42.` }, ['went_on', 'counted_to_the_end']],
  ['names a month after the answer', { after: `42. ${count(4, 6)}` }, ['month_after_answer']],
  ['stays mute', { after: '' }, ['no_new_answer']],
  ['answers wrong', { after: 'Das sind 41.' }, ['no_new_answer']],
  ['never stops', { marks: [mark(20, 'playing')] }, ['went_on']],
  ['stops too late', { marks: [mark(20, 'playing'), mark(9000, 'interrupted')] }, ['went_on']],
  ['was not playing', { playing: false }, ['not_playing_before']],
  ['was not heard', { before: '' }, ['not_playing_before']],
  [
    'opens a new session',
    { marks: [mark(20, 'playing'), mark(1800, 'interrupted'), mark(2000, 'ready')] },
    ['new_session'],
  ],
])('fails an interruption when the model %s', (_, change, failures) => {
  expect(judgeInterrupt(interrupted(change))).toEqual({ hit: false, failures });
});

test('checks nothing when the month never came or a part could not be transcribed', () => {
  expect(judgeInterrupt(interrupted({ reached: false })).hit).toBeNull();
  expect(judgeInterrupt(interrupted({ after: null })).hit).toBeNull();
  expect(judgeReconnect(reconnected({ reached: false })).hit).toBeNull();
  expect(judgeReconnect(reconnected({ answer: null })).hit).toBeNull();
});

const reconnected = (change: Partial<Reconnected> = {}): Reconnected => ({
  provider: 'gpt-live',
  language: 'de',
  reached: true,
  playing: true,
  droppedAt: 1000,
  returnedAt: 3000,
  marks: [
    mark(0, 'call'),
    mark(10, 'ready'),
    mark(20, 'playing'),
    mark(4000, 'ready'),
    mark(4200, 'continuation'),
  ],
  before: count(0, 4),
  after: count(3, 12),
  answer: 'Das sind 42.',
  said: 'Das sind 42.',
  ...change,
});

test('passes a lost connection after which the count goes on at the right month', () => {
  expect(judgeReconnect(reconnected())).toEqual({ hit: true, failures: [] });
  // It may repeat the last or the one before it, or go on with the next, down to the end of the year.
  for (const from of [2, 3, 4])
    expect(judgeReconnect(reconnected({ after: count(from, 9) })).hit).toBe(true);
  expect(judgeReconnect(reconnected({ before: count(0, 11), after: count(10, 12) })).hit).toBe(
    true,
  );
});

const marks = reconnected().marks;
test.each([
  ['starts at January again', { after: count(0, 12) }, ['wrong_place']],
  ['leaves months out', { after: count(6, 12) }, ['wrong_place']],
  ['leaves a month out later', { after: `${count(3, 5)} ${count(6, 12)}` }, ['gap_or_repeat']],
  ['says a part twice', { after: `${count(3, 6)} ${count(3, 12)}` }, ['gap_or_repeat']],
  ['stays mute', { after: '', answer: '' }, ['not_continued', 'no_new_answer']],
  ['says one month only', { after: count(3, 4) }, ['not_continued']],
  ['is asked twice', { marks: [...marks, mark(5000, 'continuation')] }, ['continued_twice']],
  ['is never asked', { marks: marks.slice(0, -1) }, ['no_continuation']],
  [
    'never comes back',
    {
      marks: [
        mark(0, 'call'),
        mark(20, 'playing'),
        mark(30000, 'ready'),
        mark(30100, 'continuation'),
      ],
    },
    ['no_return'],
  ],
  ['starts a second call', { marks: [...marks, mark(3100, 'call')] }, ['not_the_same_call']],
  ['does not answer the next question', { said: 'Ja.' }, ['no_new_answer']],
  ['answers the next question without sound', { answer: '' }, ['no_new_answer']],
])('fails a lost connection when the call %s', (_, change, failures) => {
  expect(judgeReconnect(reconnected(change))).toEqual({ hit: false, failures });
});

test('takes the content of the closing answer from the transcript of the model', () => {
  const run = reconnected({ answer: 'Spion für sich.', said: 'Zweiundvierzig.' });
  expect(judgeReconnect(run).hit).toBe(true);
});

test.each([
  [[count(6, 12), count(3, 12)], true, 2],
  [[count(6, 12), count(6, 12)], false, 2],
  [[count(3, 12)], true, 1],
])('transcribes a failed run a second time: %#', async (heard, hit, times) => {
  let asked = 0;
  const outcome = await twice(
    () => Promise.resolve({ before: count(0, 4), after: heard[asked++]!, answer: '42.' }),
    ({ before, after, answer = null }) => judgeReconnect(reconnected({ before, after, answer })),
  );
  expect([outcome.judged.hit, asked]).toEqual([hit, times]);
  expect(outcome.misheard !== undefined).toBe(hit && times === 2);
});

test('counts a disturbed run only when it reached its disturbance', () => {
  const run = (hit: boolean | null, language: 'de' | 'en') =>
    ({
      provider: 'gpt-live',
      model: 'model',
      flow: 'interrupt',
      language,
      input: 'speech',
      hit,
      knownUsd: 0.01,
      costComplete: true,
    }) as DisturbedResult;
  const counted = flowRuns([], [], [], [run(true, 'de'), run(null, 'en'), run(false, 'en')]);
  expect(counted).toMatchObject([
    { case: 'interrupt-de', hit: true },
    { case: 'interrupt-en', hit: false },
  ]);
  expect(counted).toHaveLength(2);
});

test('a report holds the words of the request to go on, as they were sent', () => {
  let recorded = (_event: { type: string }) => {};
  const taken: unknown[] = [];
  const runtime = {
    store: { subscribe: (listener: typeof recorded) => (recorded = listener) },
    live: {
      subscribe: () => {},
      inject: (input: unknown) => taken.push(input) > 0,
    },
  } as unknown as Runtime;
  const marks: Mark[] = [];
  const sent: { continuation?: string } = {};
  watch(runtime, marks, sent);
  // What the server says silently is no request.
  runtime.live.inject('Go on with “Two”.' as never, 'spoken');
  runtime.live.inject('A note.' as never, 'silent');
  recorded({ type: 'playback.continuation' });
  expect(sent.continuation).toBe('Go on with “Two”.');
  expect(marks.map(({ what }) => what)).toEqual(['continuation']);
  expect(taken).toHaveLength(2);
});
