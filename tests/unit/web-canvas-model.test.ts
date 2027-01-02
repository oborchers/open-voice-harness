import { expect, test } from 'bun:test';
import * as model from '../../apps/web/ui/canvas/model';
import { decision } from './web-canvas-fixtures';
import type { Decision } from '@ovh/core/contracts';

const now = Date.parse('2027-01-01T12:00:00.000Z');
const series = (position?: number) => ({
  series: { key: 'weekly', edition: '1', title: 'Weekly review', ...(position && { position }) },
});

test('a deadline comes first, then the arrival, and one series is one row', () => {
  const soon = { deadline: '2027-01-02T09:00:00.000Z' };
  const later = { deadline: '2027-01-03T09:00:00.000Z' };
  const all = [
    decision(1),
    decision(2, later),
    decision(3, series(2)),
    decision(4, soon),
    decision(5, series(1)),
    decision(6, { ...series() }),
  ];
  const lists = model.lists(all, now);
  expect(lists.toDecide.map((row) => row.title)).toEqual([
    'Question 4?',
    'Question 2?',
    'Question 1?',
    'Weekly review',
  ]);
  // A later arrival goes to the end of its series.
  expect(model.walk(lists).slice(3)).toEqual([all[4]!.id, all[2]!.id, all[5]!.id]);
  expect(model.inSeries(all, all[2]!)).toEqual({ title: 'Weekly review', at: 2, of: 3 });
  expect(model.inSeries(all, all[0]!)).toBeUndefined();
  expect(model.inSeries([], all[2]!)).toBeUndefined();
});

test('only a named option is recommended, and never in an approval', () => {
  const content = { recommendation: 'B is best', recommended: 'B' };
  expect(model.recommendedOption(decision(1).content)).toBeUndefined();
  expect(model.recommendedOption(decision(1, content).content)).toBe('B');
  expect(
    model.recommendedOption(decision(1, { ...content, form: 'approval' }).content),
  ).toBeUndefined();
});

test('a long question is read as its first sentence and the rest, a short one as it is', () => {
  const short = 'The stand costs 1.900 Euro. Do we take it?';
  expect(model.questionParts(short)).toEqual({ lead: short, rest: '' });
  const lead = 'The stand in hall 4 costs 1.900 Euro, e.g. without power.';
  const rest = `${'It lies closer to the entrance than last year. '.repeat(3)}Do we take it?`;
  expect(model.questionParts(`${lead} ${rest}`)).toEqual({ lead, rest });
  expect(model.questionParts(`First line\n${rest}`)).toEqual({ lead: 'First line', rest });
  const unbroken = 'word '.repeat(60);
  expect(model.questionParts(unbroken)).toEqual({ lead: unbroken, rest: '' });
});

test('a question is set in one of three sizes by its length', () => {
  const sizes = [90, 91, 180, 181].map((length) => model.questionSize('x'.repeat(length)));
  expect(sizes).toEqual(['short', 'medium', 'medium', 'long']);
});

test('an answer can be taken back until its sender has read it', () => {
  const answer = (kind: string) => ({ seq: 1, kind });
  const can = (extra: Partial<Record<keyof Decision, unknown>>) =>
    model.undoable(decision(1, {}, extra));
  expect(can({})).toBe(false);
  expect(can({ state: 'answered', answer: answer('answer') })).toBe(true);
  expect(can({ state: 'submitted', answer: answer('answer') })).toBe(true);
  expect(can({ state: 'clarifying', answer: answer('question') })).toBe(true);
  expect(can({ state: 'open', answer: answer('later') })).toBe(true);
  expect(can({ state: 'open', answer: answer('question') })).toBe(false);
  expect(can({ state: 'done', answer: answer('answer') })).toBe(false);
  expect(can({ state: 'answered', answer: answer('answer'), passed_on: true })).toBe(false);
});

test('what is put off or answered leaves the open list, what is finished leaves altogether', () => {
  const later = { seq: 1, kind: 'later' as const };
  const all = [
    decision(1),
    decision(2, {}, { answer: later }),
    decision(3, {}, { answer: later, snoozed_until: '2027-01-02T09:00:00.000Z' }),
    decision(4, {}, { answer: later, snoozed_until: '2027-01-01T09:00:00.000Z' }),
    decision(5, {}, { state: 'submitted' }),
    decision(6, {}, { state: 'done' }),
    decision(7, {}, { state: 'closed' }),
    decision(8, {}, { state: 'clarifying' }),
    decision(9, {}, { state: 'failed' }),
  ];
  const lists = model.lists(all, now);
  const titles = (rows: model.Row[]) => rows.map((row) => row.title);
  expect(titles(lists.toDecide)).toEqual(['Question 1?', 'Question 4?']);
  expect(titles(lists.asked)).toEqual(['Question 8?']);
  expect(titles(lists.later)).toEqual(['Question 2?', 'Question 3?']);
  expect(titles(lists.sent)).toEqual(['Question 5?', 'Question 9?']);
});

test('after a decision comes the next one, at the end the one before', () => {
  expect(model.following(['a', 'b', 'c'], 'b')).toBe('c');
  expect(model.following(['a', 'b', 'c'], 'c')).toBe('b');
  expect(model.following(['a'], 'a')).toBeUndefined();
  expect(model.neighbours(['a', 'b'], 'a')).toEqual({ previous: undefined, next: 'b' });
  expect(model.neighbours(['a', 'b'], 'b')).toEqual({ previous: 'a', next: undefined });
  expect(model.neighbours(['a', 'b'], 'gone')).toEqual({ previous: undefined, next: 'a' });
});

test('a passed deadline is overdue while the question is open', () => {
  const due = { deadline: '2027-01-01T11:00:00.000Z' };
  expect(model.overdue(decision(1, due), now)).toBe(true);
  expect(model.overdue(decision(1, due, { state: 'done' }), now)).toBe(false);
  expect(model.overdue(decision(1), now)).toBe(false);
});

test('one line says where a decision stands', () => {
  const stands = (extra: Partial<Record<keyof Decision, unknown>>) =>
    model.standing(decision(1, {}, extra), now);
  expect(stands({})).toBeUndefined();
  expect(stands({ state: 'clarifying' })).toBe('You asked back. Waiting for a reply.');
  expect(stands({ state: 'submitted' })).toBe('Sent, waiting for confirmation');
  expect(stands({ state: 'answered' })).toBe('Answered');
  expect(stands({ state: 'done' })).toBe('Done');
  expect(stands({ state: 'failed' })).toBe('Failed');
  expect(stands({ state: 'closed' })).toBe('Withdrawn by web-agent');
  expect(stands({ state: 'closed', closed_reason: 'superseded' })).toBe(
    'Replaced by a newer question',
  );
  expect(stands({ state: 'closed', closed_reason: 'answered_elsewhere' })).toBe(
    'Answered in chat, according to web-agent',
  );
  const answer = { seq: 1, kind: 'later' as const };
  expect(stands({ answer })).toBe('Put off');
  expect(stands({ answer, snoozed_until: '2027-01-04T09:00:00.000Z' })).toStartWith(
    'Put off until Mon',
  );
});

test('an answer reads as the chosen options, the filled fields and the words', () => {
  const content = {
    options: [{ id: 'A', label: 'Ship it' }],
    fields: [{ id: 'name', label: 'Name' }],
  };
  const answered = (answer: Record<string, unknown>) =>
    model.answerWords(decision(1, content, { answer: { seq: 1, kind: 'answer', ...answer } }));
  expect(answered({ option_ids: ['A', 'gone'], text: 'today' })).toBe('A Ship it, gone, today');
  expect([0, 1, 25, 26].map(model.letter)).toEqual(['A', 'B', 'Z', '27']);
  expect(answered({ values: { name: 'Pat', other: 'x' } })).toBe('Name: Pat, other: x');
  expect(answered({})).toBe('Done');
  expect(model.answerWords(decision(1))).toBeUndefined();
});

test('later offers an hour, tomorrow and the next Monday', () => {
  // A Friday, then a Monday, in the time of the device.
  for (const [today, days] of [
    [new Date(2027, 0, 1, 14, 30), 3],
    [new Date(2027, 0, 4, 14, 30), 7],
  ] as const) {
    const [hour, tomorrow, monday] = model.laterTimes(today.getTime());
    expect(Date.parse(hour!.until) - today.getTime()).toBe(3_600_000);
    const atNine = (ahead: number) =>
      new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead, 9).toISOString();
    expect(tomorrow!.until).toBe(atNine(1));
    expect(monday!.until).toBe(atNine(days));
  }
});
