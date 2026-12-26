import { expect, test } from 'bun:test';
import claude from '../../examples/acp/claude.toml';
import codex from '../../examples/acp/codex.toml';
import goose from '../../examples/acp/goose.toml';
import opencode from '../../examples/acp/opencode.toml';
import pi from '../../examples/acp/pi.toml';
import { agentQuirk, codingAgents } from '../../packages/server/src/bootstrap/coding-agents';

test('the agents added from the settings are the verified example entries', () => {
  const examples: Record<string, unknown> = { claude, codex, pi, opencode, goose };
  expect(Object.keys(codingAgents).sort()).toEqual(Object.keys(examples).sort());
  for (const [name, entry] of Object.entries(codingAgents))
    expect<unknown>(entry).toEqual((examples[name] as Examples).profile.agents[name]);
});

test('traits that no list reports are recognised by what an agent starts', () => {
  expect(agentQuirk(codingAgents.pi)).toBe('never-asks');
  expect(agentQuirk({ command: '/usr/local/bin/goose', args: ['acp'] })).toBe('own-mode');
  expect(agentQuirk({ command: 'opencode', args: ['acp'] })).toBe('changes-own-default');
  expect(agentQuirk(codingAgents.codex)).toBeUndefined();
  expect(agentQuirk({})).toBeUndefined();
});

type Examples = { profile: { agents: Record<string, unknown> } };
