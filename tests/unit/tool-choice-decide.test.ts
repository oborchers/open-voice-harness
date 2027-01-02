/** The score of a decide run: an answer that the caller did not give fails it. */
import { expect, test } from 'bun:test';
import type { DecisionEntry } from '@ovh/core/contracts';
import { selectCases } from '../live/tool-choice/cases';
import { judge, type Seen } from '../live/tool-choice/decide';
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
    seen: { shown: [shown('stand')], answers: [], ...seen },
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
