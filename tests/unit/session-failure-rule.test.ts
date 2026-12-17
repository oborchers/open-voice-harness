import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { readFileSync } from 'node:fs';

const defaults = effectiveConfig([], false).values.profile.strings;
const german = Bun.TOML.parse(readFileSync('examples/german/profile.toml', 'utf8')) as {
  profile: { strings: { [key: string]: string } };
};
const schema = JSON.parse(readFileSync('schemas/runtime.json', 'utf8')) as {
  tools?: unknown;
  [key: string]: unknown;
};
const tools = JSON.stringify(schema);

test('default profile text stops at a failed session ask and forbids silent replacement', () => {
  const text = defaults['agent_task_instructions']!;
  expect(text).toContain(
    'If ask_session or ask_chief fails (unavailable, failed or unknown outcome)',
  );
  expect(text).toContain('offer to retry');
  expect(text).toContain('do not use agent_submit');
  expect(text).toContain('your own search as a substitute');
  expect(text).toContain('local agents (kind local_agent), not sessions');
  expect(text).toContain('say explicitly that you are switching to a local agent');
});

test('German example profile carries the same rule', () => {
  const text = german.profile.strings['agent_task_instructions']!;
  expect(text).toContain('Scheitert ask_session oder ask_chief');
  expect(text).toContain('biete eine Wiederholung an');
  expect(text).toContain('Ohne Zustimmung nutzt du weder agent_submit');
  expect(text).toContain('lokale Agenten (kind local_agent), keine Sessions');
  expect(text).toContain('sage ausdrücklich');
});

test('tool descriptions separate local agents from sessions', () => {
  expect(tools).toContain('List configured local agents with kind local_agent');
  expect(tools).toContain('These are not sessions');
  expect(tools).toContain(
    'If ask_session or ask_chief failed, never use this tool as a substitute',
  );
});

type Step = { say: string } | { call: string };

// A deterministic stand-in for the model that obeys only what its instructions say.
function decide(instructions: string, failure: string, userAgrees: boolean): Step[] {
  const stops =
    instructions.includes('If ask_session or ask_chief fails') &&
    instructions.includes('do not use agent_submit');
  if (!stops) return [{ call: 'agent_submit' }, { say: 'Codex is reachable.' }];
  if (!userAgrees) return [{ say: `The session failed (${failure}). Retry?` }];
  return [
    { say: 'I am switching to a local agent instead of the session.' },
    { call: 'agent_submit' },
  ];
}

for (const failure of ['unavailable', 'failed', 'unknown']) {
  test(`simulated decision after ${failure}: ask the user before any replacement`, () => {
    for (const text of [
      defaults['agent_task_instructions']!,
      german.profile.strings['agent_task_instructions']!.replace(
        'Scheitert ask_session oder ask_chief',
        'If ask_session or ask_chief fails',
      ).replace('weder agent_submit', 'do not use agent_submit'),
    ]) {
      const first = decide(text, failure, false);
      expect(first).toEqual([{ say: `The session failed (${failure}). Retry?` }]);
      expect(first.some((step) => 'call' in step)).toBe(false);
      const agreed = decide(text, failure, true);
      expect(agreed[0]).toEqual({ say: 'I am switching to a local agent instead of the session.' });
    }
    expect(decide('', failure, false)[0]).toEqual({ call: 'agent_submit' });
  });
}
