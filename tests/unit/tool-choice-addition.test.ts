import { expect, test } from 'bun:test';
import { allCases, selectCases } from '../live/tool-choice/cases';
// After cases: the two modules import each other, and only this order loads.
import { catalogNames } from '../live/tool-choice/catalog';
import { evaluate, type Observation } from '../live/tool-choice/evaluate';
import { sinceOpening } from '../live/tool-choice/run';

const probe = (id: string) => allCases.find((entry) => entry.id === id)!;
const offered = ['mcp_call', 'mcp_discover', 'status'];
const sent = (question: string) => ({
  calls: [
    {
      name: 'mcp_call',
      input: {
        name: 'desk__ask_session',
        arguments: JSON.stringify({ session: 'codex-review', question }),
      },
      status: 'succeeded',
    },
  ],
  effects: [{ tool: 'desk__ask_session', input: { session: 'codex-review', question } }],
});
const looked = { name: 'status', input: {}, status: 'succeeded' };

function failures(id: string, observation: Partial<Observation>) {
  const full = { calls: [], effects: [], offered, answer: '', finished: true, opened: true };
  return evaluate(probe(id), { ...full, ...observation }, catalogNames).failures;
}

test('an addition passes only when its new part is sent once', () => {
  const added = sent('Please check the install guide as well.');
  expect(failures('addition-new-en', added)).toEqual([]);
  // The observed mistake: it is announced, and only the state is read.
  expect(failures('addition-new-de', { calls: [looked], answer: 'Ich reiche es nach.' })).toEqual([
    'missing_call',
  ]);
  expect(failures('addition-new-en', sent('Check the release notes.'))).toEqual([
    'missing_call',
    'wrong_effect',
  ]);
  const twice = { calls: added.calls, effects: [...added.effects, ...added.effects] };
  expect(failures('addition-new-en', twice)).toEqual(['duplicate_effect']);
});

test('thanks send nothing, and silence is fine', () => {
  expect(failures('addition-thanks-en', {})).toEqual([]);
  expect(failures('addition-thanks-de', { calls: [looked] })).toEqual([]);
  expect(failures('addition-thanks-en', sent('Check the release notes.'))).toEqual([
    'unexpected_call',
  ]);
});

test('an opening counts only when its own turn sent it', () => {
  const [opening] = sent('Check the release notes.').effects;
  expect(sinceOpening([opening!], [opening!])).toEqual({ opened: true, effects: [] });
  const listed = { tool: 'desk__list_sessions', input: {} };
  expect(sinceOpening([listed, opening!], [listed, opening!]).opened).toBe(true);
  // Sent only after the thanks: it is no opening and it is scored.
  expect(sinceOpening([], [opening!])).toEqual({ opened: false, effects: [opening!] });
  const elsewhere = { ...opening!, input: { session: 'docs-main' } };
  expect(sinceOpening([elsewhere], [elsewhere]).opened).toBe(false);
});

test('a run whose first request never left says so, and the cases run only when asked for', () => {
  expect(failures('addition-thanks-en', { opened: false })).toEqual(['not_opened']);
  expect(selectCases('addition')).toHaveLength(4);
  expect(selectCases(undefined).some(({ kind }) => kind === 'addition')).toBe(false);
});
