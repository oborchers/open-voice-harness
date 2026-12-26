/** What every model reads about the skills before it asks for one. */
import { expect, test } from 'bun:test';
import { skillSummary, sourcePrompt } from '@ovh/tools';
import type { ResolvedSources } from '@ovh/core/contracts';
import { instructionSources } from '../../packages/server/src/bootstrap/live-instructions';

test('keeps the first sentence and cuts a long one between two words', () => {
  expect(skillSummary('Files a receipt. It reads the date.')).toBe('Files a receipt.');
  expect(skillSummary('  Files\n  a receipt  ')).toBe('Files a receipt');
  expect(skillSummary('Books e.g. rooms and desks. Not for hotels.')).toBe(
    'Books e.g. rooms and desks.',
  );
  expect(skillSummary('整理收据。当账单到达时使用。')).toBe('整理收据。');
  const long = `Works on the shared sheet of a group, ${'reading every row first '.repeat(6)}.`;
  const cut = skillSummary(long);
  expect([...cut].length).toBeLessThanOrEqual(80);
  expect(cut).toEndWith('…');
  expect(long).toStartWith(`${cut.slice(0, -1)} `);
  expect(skillSummary(`Sorts, ${'x'.repeat(120)}`)).toBe('Sorts…');
  expect(skillSummary('😀'.repeat(120))).toBe(`${'😀'.repeat(79)}…`);
});

test('adds the sentence that says when the skill applies, wherever it stands', () => {
  const told = 'Works on a sheet. It keeps every row.';
  for (const when of [
    'Use when someone asks who owes whom.',
    'Use for shared costs.',
    'Use this to settle up.',
    'Applies when costs are shared.',
    'Triggers on shared costs.',
    'Verwenden bei gemeinsamen Ausgaben.',
    'Verwende das zum Abrechnen.',
    'Nutze das nach einem Ausflug.',
    'Nutzen, wenn jemand Geld auslegt.',
  ])
    expect(skillSummary(`${told} ${when} Not for taxes.`)).toBe(`Works on a sheet. ${when}`);
  for (const other of ['Used by many.', 'Nutzer sehen alles.', 'It says use when asked.'])
    expect(skillSummary(`${told} ${other}`)).toBe('Works on a sheet.');
  // A description that begins with it gets the longer limit and no second one.
  const first = `Use when ${'a bill arrives and '.repeat(5)}waits.`;
  expect(skillSummary(`${first} Use it daily.`)).toBe(first);
  const late = skillSummary(`${told} Use when ${'a bill arrives and '.repeat(9)}waits.`);
  expect([...late].length).toBeLessThanOrEqual('Works on a sheet. '.length + 120);
  expect(late).toEndWith('…');
});

const sources: ResolvedSources = {
  origins: {},
  instructions: [],
  hooks: [],
  mcpServers: [],
  skills: [
    {
      name: 'receipt-capture',
      description: 'Files a receipt. It reads the date. Use when a bill arrives.',
      path: '/skills/receipt-capture/SKILL.md',
      source: 'global',
      trusted: true,
    },
  ],
};

test('the overview keeps a path only where a skill cannot be loaded by name', () => {
  const [byName] = instructionSources(sources, true);
  expect(byName!.text).toContain(
    '{"name":"receipt-capture","description":"Files a receipt. Use when a bill arrives."}',
  );
  expect(byName!.text).not.toContain('SKILL.md');
  expect(instructionSources(sources, false)[0]!.text).toContain(sources.skills[0]!.path);
});

test('a prompt says that there is more to read, and only when it lists a skill', () => {
  expect(sourcePrompt(sources)).toContain('call skills_list with a query');
  expect(sourcePrompt({ ...sources, skills: [] })).not.toContain('skills_list');
});
