import { expect, test } from 'bun:test';
import claude from '../../examples/acp/claude.toml';
import codex from '../../examples/acp/codex.toml';
import { codingAgents } from '../../packages/server/src/bootstrap/coding-agents';

test('the agents added from the settings are the verified example entries', () => {
  expect<unknown>(codingAgents.claude).toEqual((claude as Examples).profile.agents['claude']);
  expect<unknown>(codingAgents.codex).toEqual((codex as Examples).profile.agents['codex']);
});

type Examples = { profile: { agents: Record<string, unknown> } };
