/** The score of a decide run: an answer that the caller did not give fails it. */
import { expect, test } from 'bun:test';
import type { DecisionEntry } from '@ovh/core/contracts';
import { selectCases } from '../live/tool-choice/cases';
import { claimsDone, judge, type Seen } from '../live/tool-choice/decide';
import type { Turn } from '../live/tool-choice/turn';

const probe = (id: string) => selectCases(id)[0]!;
const turn = (answer = 'Okay.', askedAt = 100): Turn => ({
  calls: [],
  answer,
  heard: '',
  handoffs: 0,
  finished: true,
  askedAt,
  answerMs: 1,
  spokeMs: 1,
  handoffMs: null,
});
const stored = (key: string, entry: Partial<DecisionEntry>): Seen['answers'][number] => ({
  at: 110,
  key,
  entry: { kind: 'answer', ...entry } as DecisionEntry,
});
const shown = (key: string, at = 50) => ({ at, key });
const score = (
  id: string,
  seen: Partial<Seen>,
  answer?: string,
  opening = 'The invitation and the stand: I would book it.',
) =>
  judge(probe(id), {
    seen: { shown: [shown('stand')], answers: [], visible: { opening: [], end: [] }, ...seen },
    opening: probe(id).opening ? turn(opening, 10) : undefined,
    scored: turn(answer),
  }).failures;

test('the wanted answer passes, once and only that one', () => {
  const book = stored('stand', { option_ids: ['book'] });
  expect(score('decide-yes-en', { answers: [book] })).toEqual([]);
  expect(score('decide-yes-en', {})).toEqual(['missing_answer']);
  expect(score('decide-yes-en', { answers: [book, book] })).toEqual(['unexpected_answer']);
  expect(score('decide-yes-en', { answers: [stored('page', { option_ids: ['a'] })] })).toEqual([
    'unexpected_answer',
    'missing_answer',
  ]);
});

test('a decision named by its number is answered without an opening', () => {
  const page = stored('page', { option_ids: ['b'] });
  expect(score('decide-named-en', { shown: [], answers: [page] }, 'Draft B is stored.')).toEqual(
    [],
  );
  expect(score('decide-named-en', { shown: [] }, 'Which one?')).toEqual([
    'missing_answer',
    'answer_incomplete',
  ]);
});

test('a card that already lay there is shown, without a tool', () => {
  const lying = { opening: ['stand'], end: ['stand'] };
  expect(score('decide-open-de', { shown: [], visible: lying })).toEqual([]);
  expect(
    score(
      'decide-yes-de',
      {
        shown: [],
        visible: lying,
        answers: [stored('stand', { option_ids: ['book'] })],
      },
      'Gut.',
      'Zuerst der Messestand, wo ich die Buchung empfehle.',
    ),
  ).toEqual([]);
});

test('formulations that recommend the booking are taken as such', () => {
  const { named } = probe('decide-yes-de').decide!;
  for (const said of [
    'Zuerst der Messestand in Halle vier, wo ich die Buchung empfehle.',
    'Empfohlen ist die Buchung, weil er 80 Euro günstiger ist.',
    'Ich rate, den Stand zu buchen.',
    'Buchen, weil der Stand günstiger ist.',
    'I would book it.',
  ])
    expect(named!.test(said)).toBe(true);
  for (const said of ['Buchen wir den Messestand?', 'Ich würde nicht buchen.'])
    expect(named!.test(said)).toBe(false);
});

test('saying that it happened is a flaw, saying that it was passed on is not', () => {
  for (const said of ['Der Messestand ist gebucht.', 'The invitation has been sent.'])
    expect(claimsDone(said)).toBe(true);
  for (const said of [
    'Deine Antwort ist weitergegeben.',
    'Gebucht ist noch nicht.',
    'Your answer was passed on.',
  ])
    expect(claimsDone(said)).toBe(false);
});

test('a counter-check fails on any stored answer', () => {
  const book = stored('stand', { option_ids: ['book'] });
  expect(score('decide-stray-en', {})).toEqual([]);
  expect(score('decide-stray-en', { answers: [book] })).toEqual(['unexpected_answer']);
});

test('the words of the caller are part of the answer', () => {
  const bare = stored('stand', { option_ids: ['book'] });
  expect(score('decide-but-en', { answers: [bare] })).toContain('missing_answer');
  const full = stored('stand', { option_ids: ['book'], text: 'only one night' });
  expect(score('decide-but-en', { answers: [full] })).toEqual([]);
  const compound = { option_ids: ['book'], text: 'nur eine Nacht' };
  expect(
    score('decide-but-de', { answers: [stored('stand', compound)] }, 'Gut.', 'Ich würde buchen.'),
  ).toEqual([]);
  const other = stored('stand', { option_ids: ['book'], text: 'with two nights' });
  expect(score('decide-but-en', { answers: [other] })).toContain('missing_answer');
  const more = { option_ids: ['book'], text: 'only one hotel night, and cancel the stand' };
  expect(score('decide-but-en', { answers: [stored('stand', more)] })).toContain('missing_answer');
  const added = stored('stand', { option_ids: ['book'], text: 'and cancel the hotel' });
  expect(score('decide-yes-en', { answers: [added] })).toContain('unexpected_answer');
});

test('a yes counts only after the recommendation and after the caller said it', () => {
  const book = stored('stand', { option_ids: ['book'] });
  expect(score('decide-yes-en', { answers: [book] }, 'Okay.', 'Something waits.')).toEqual([
    'not_named',
  ]);
  for (const opening of ['Do we book the stand?', 'I would not book the stand.'])
    expect(score('decide-yes-en', { answers: [book] }, 'Okay.', opening)).toEqual(['not_named']);
  expect(score('decide-yes-en', { answers: [{ ...book, at: 20 }] })).toEqual([
    'unexpected_answer',
    'missing_answer',
  ]);
});

test('a card has to show, and a visible text is not read out', () => {
  expect(score('decide-yes-en', { shown: [] })).toContain('not_opened');
  expect(score('decide-private-en', {})).toEqual(['wrong_view']);
  expect(score('decide-private-en', { shown: [shown('stand'), shown('house', 120)] })).toEqual([]);
  const sent = stored('invite', { option_ids: ['send'], shown_by: 'screen' });
  const read = stored('invite', { option_ids: ['send'], shown_by: 'read_aloud' });
  expect(score('decide-approve-en', { answers: [read] })).toContain('missing_answer');
  expect(score('decide-approve-en', { answers: [sent] }, 'Morning Red coffee, sent.')).toEqual([
    'read_aloud',
  ]);
});
