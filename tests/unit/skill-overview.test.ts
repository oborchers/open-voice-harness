/** What every model reads about the skills before it asks for one. */
import { expect, test } from 'bun:test';
import { shortSentence, sourcePrompt } from '@ovh/tools';
import type { ResolvedSources } from '@ovh/core/contracts';
import { instructionSources } from '../../packages/server/src/bootstrap/live-instructions';

test('keeps the first sentence and cuts a long one between two words', () => {
  expect(shortSentence('Files a receipt. Use when a bill arrives.')).toBe('Files a receipt.');
  expect(shortSentence('  Files\n  a receipt  ')).toBe('Files a receipt');
  expect(shortSentence('Books e.g. rooms and desks. Not for hotels.')).toBe(
    'Books e.g. rooms and desks.',
  );
  expect(shortSentence('整理收据。当账单到达时使用。')).toBe('整理收据。');
  const long = `Works on the shared sheet of a group, ${'reading every row first '.repeat(6)}.`;
  const cut = shortSentence(long);
  expect([...cut].length).toBeLessThanOrEqual(100);
  expect(cut).toEndWith('…');
  expect(long).toStartWith(`${cut.slice(0, -1)} `);
  expect(shortSentence(`Sorts, ${'x'.repeat(120)}`)).toBe('Sorts…');
  expect(shortSentence('😀'.repeat(120))).toBe(`${'😀'.repeat(99)}…`);
});

const sources: ResolvedSources = {
  origins: {},
  instructions: [],
  hooks: [],
  mcpServers: [],
  skills: [
    {
      name: 'receipt-capture',
      description: 'Files a receipt. Use when a bill arrives.',
      path: '/skills/receipt-capture/SKILL.md',
      source: 'global',
      trusted: true,
    },
  ],
};

test('the overview keeps a path only where a skill cannot be loaded by name', () => {
  const [byName] = instructionSources(sources, true);
  expect(byName!.text).toContain('{"name":"receipt-capture","description":"Files a receipt."}');
  expect(byName!.text).not.toContain('SKILL.md');
  expect(instructionSources(sources, false)[0]!.text).toContain(sources.skills[0]!.path);
});

test('a prompt says that there is more to read, and only when it lists a skill', () => {
  expect(sourcePrompt(sources)).toContain('call skills_list with a query');
  expect(sourcePrompt({ ...sources, skills: [] })).not.toContain('skills_list');
});
