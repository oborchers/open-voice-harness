import { expect, test } from 'bun:test';
import { parseAgentTurnInput } from '@ovh/core';
import claudeHooks from '../../skills-sessions/hooks/hooks.json';
import codexHooks from '../../skills-sessions/codex-hooks.json';

const fields = (hooks: typeof claudeHooks | typeof codexHooks) =>
  Object.values(hooks.hooks).map(([entry]) => entry!.hooks[0]!);

test.each([
  ['Claude Code', claudeHooks, 'plugin:ovh:ovh'],
  ['Codex', codexHooks, 'ovh'],
])('the hooks of %s pass an input that OVH takes', (_program, hooks, server) => {
  for (const hook of fields(hooks)) {
    expect(hook).toMatchObject({ type: 'mcp_tool', tool: 'agent_turn', server });
    // As the program fills it in, with a value for every placeholder.
    const filled = Object.fromEntries(
      Object.entries(hook.input).map(([key, value]) => [key, value.replace(/\$\{\w+\}/, 'x')]),
    );
    expect(() => parseAgentTurnInput(filled)).not.toThrow();
  }
});

test('the Codex hooks name no field that Codex lacks', () => {
  // Codex fails a whole hook over one unknown field.
  expect(JSON.stringify(codexHooks)).not.toContain('background_tasks');
  expect(JSON.stringify(codexHooks)).not.toContain('prompt_id');
});
