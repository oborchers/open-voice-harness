import { expect, test } from 'bun:test';
import claude from '../../examples/acp/claude.toml';
import codex from '../../examples/acp/codex.toml';
import pi from '../../examples/acp/pi.toml';
import { agentQuirk, codingAgents } from '../../packages/server/src/bootstrap/coding-agents';

test('the agents added from the settings are the verified example entries', () => {
  expect<unknown>(codingAgents.claude).toEqual((claude as Examples).profile.agents['claude']);
  expect<unknown>(codingAgents.codex).toEqual((codex as Examples).profile.agents['codex']);
  expect<unknown>(codingAgents.pi).toEqual((pi as Examples).profile.agents['pi']);
});

test('traits that no list reports are recognised by what an agent starts', () => {
  expect(agentQuirk(codingAgents.pi)).toBe('never-asks');
  expect(agentQuirk({ command: '/usr/local/bin/goose', args: ['acp'] })).toBe('own-mode');
  expect(agentQuirk({ command: 'opencode', args: ['acp'] })).toBe('changes-own-default');
  expect(agentQuirk(codingAgents.codex)).toBeUndefined();
  expect(agentQuirk({})).toBeUndefined();
});

type Examples = { profile: { agents: Record<string, unknown> } };
