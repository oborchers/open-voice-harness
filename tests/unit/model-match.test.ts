import { expect, test } from 'bun:test';
import { matchChoice } from '../../packages/agents/src/model-match';
import lists from '../fixtures/acp-model-options.json';

const agents = ['pi', 'opencode', 'goose'] as const;
const prefix = { pi: 'openrouter/openai/', opencode: 'openrouter/openai/', goose: 'openai/' };

for (const agent of agents) {
  test(`${agent}: spoken names resolve to one advertised ID, or ask`, () => {
    const models = lists[agent].models;
    const id = `${prefix[agent]}gpt-6.2-sol`;
    for (const spoken of ['GPT 6.2 Sol', 'gpt-6.2-sol', 'ChatGPT 6.2 Sol', 'Chat GPT 6,2 sol', id])
      expect(matchChoice(spoken, models)).toEqual({ value: id, exact: true });
    const family = matchChoice('ChatGPT 6.2', models);
    expect(family).toMatchObject({ ambiguous: true });
    if ('value' in family) return;
    // OpenCode lists no batch variants.
    const total = agent === 'opencode' ? 4 : 8;
    expect(family.total).toBe(total);
    expect(family.candidates).toHaveLength(Math.min(total, 5));
    expect(family.candidates.slice(0, 2).sort()).toEqual([
      `${prefix[agent]}gpt-6.2-astra`,
      `${prefix[agent]}gpt-6.2-sol`,
    ]);
    expect(matchChoice('GPT 9 Nova', models)).toMatchObject({
      ambiguous: false,
      total: models.length,
    });
  });
}

test('effort levels match by name and never fall to another level', () => {
  const levels = ['off', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
    value,
    name: `Thinking: ${value}`,
  }));
  expect(matchChoice('Medium', levels)).toEqual({ value: 'medium', exact: true });
  expect(matchChoice('high', levels)).toEqual({ value: 'high', exact: true });
  expect(matchChoice('extra high', levels)).toEqual({ value: 'xhigh', exact: true });
  expect(matchChoice('turbo', levels)).toMatchObject({ ambiguous: false, total: 6 });
  expect(matchChoice('!!', levels)).toMatchObject({ ambiguous: false });
});

test('a version keeps its dots and dashes apart from another version', () => {
  const models = ['claude-haiku-4-5', 'claude-haiku-5'].map((value) => ({ value, name: value }));
  expect(matchChoice('Haiku 4.5', models)).toEqual({ value: 'claude-haiku-4-5', exact: false });
  expect(matchChoice('Haiku 5', models)).toEqual({ value: 'claude-haiku-5', exact: false });
});
