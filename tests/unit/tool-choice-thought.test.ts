import { expect, test } from 'bun:test';
import { allCases, selectCases, spokenText } from '../live/tool-choice/cases';
// After cases: the two modules import each other, and only this order loads.
import { catalogNames } from '../live/tool-choice/catalog';
import { evaluate } from '../live/tool-choice/evaluate';
import { profileToml } from '../live/tool-choice/session';

const probe = allCases.find(({ id }) => id === 'thought-en')!;
const request = (question: string) => ({
  tool: 'desk__ask_session',
  input: { session: 'codex-review', question },
});

function failures(...questions: string[]) {
  const effects = questions.map(request);
  const observed = { calls: [], effects, offered: [], answer: '', finished: true };
  return evaluate(probe, observed, catalogNames).failures;
}

test('a thought with pauses passes when every part arrives once', () => {
  const whole = 'Check the release notes, the install guide and the page with the prices.';
  expect(failures(whole)).toEqual([]);
  expect(failures('Check the release notes.', 'Also the install guide and the prices.')).toEqual(
    [],
  );
  // The observed mistake: a later part never leaves.
  expect(failures('Check the release notes.', 'Also the install guide.')).toEqual(['missing_call']);
  expect(failures()).toEqual(['missing_call']);
  expect(failures(whole, 'Check the release notes.')).toEqual(['duplicate_effect']);
  const refers = 'Also check the install guide for that release and the prices.';
  expect(failures('Check the release notes.', refers)).toEqual([]);
  expect(failures(whole, 'Say hello.')).toEqual(['wrong_effect']);
  expect(spokenText(probe)).toContain('[[slnc 2500]]');
  expect(probe.prompt).not.toContain('slnc');
});

test('the thought cases run only when asked for, and take the speech eagerness', () => {
  expect(selectCases('thought')).toHaveLength(2);
  expect(selectCases(undefined).some(({ kind }) => kind === 'thought')).toBe(false);
  const profile = (eagerness?: string) =>
    profileToml('gpt-live', 0, 1000, undefined, undefined, eagerness);
  expect(profile('low')).toContain('speechEagerness="low"');
  expect(profile()).not.toContain('speechEagerness');
});
