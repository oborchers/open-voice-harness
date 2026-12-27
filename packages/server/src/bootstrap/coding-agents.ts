import type { RuntimeConfig } from '@ovh/core/contracts';

type AgentProfile = NonNullable<RuntimeConfig['profile']['agents']>[string];

/** Traits of an agent that no list reports, recognised by what its profile starts. */
export function agentQuirk({ command, args }: Pick<AgentProfile, 'command' | 'args'>) {
  const started = [command ?? '', ...(args ?? [])].map((part) => part.split(/[\\/]/).at(-1)!);
  if (started.some((part) => part.startsWith('pi-acp'))) return 'never-asks';
  if (started[0] === 'goose') return 'own-mode';
  if (started[0] === 'opencode') return 'changes-own-default';
}

/** The key variables to suggest, as far as a real run proved that the agent reads them. */
export function agentKeyVariables(
  profile: Pick<AgentProfile, 'command' | 'args'>,
): readonly string[] {
  return agentQuirk(profile) ? ['OPENROUTER_API_KEY'] : [];
}

/** The startup-verified ACP entries of examples/acp. A test keeps both identical. */
export const codingAgents = {
  claude: {
    backend: 'acp',
    harness: 'claude-code',
    command: 'npx',
    args: ['--yes', '@agentclientprotocol/claude-agent-acp@0.117.1'],
    env_allow: [],
    effect_guarantee: 'opaque',
    startTimeoutMs: 120000,
  },
  codex: {
    backend: 'acp',
    harness: 'codex',
    command: 'npx',
    args: ['--yes', '@agentclientprotocol/codex-acp@2.14.0'],
    env_allow: [],
    effect_guarantee: 'opaque',
    startTimeoutMs: 120000,
  },
  pi: {
    backend: 'acp',
    command: 'npx',
    args: ['--yes', 'pi-acp@0.0.36'],
    env_allow: [],
    effect_guarantee: 'opaque',
    startTimeoutMs: 120000,
  },
  opencode: {
    backend: 'acp',
    command: 'opencode',
    args: ['acp'],
    env_allow: [],
    effect_guarantee: 'opaque',
  },
  goose: {
    backend: 'acp',
    command: 'goose',
    args: ['acp'],
    env_allow: [],
    effect_guarantee: 'opaque',
  },
} satisfies Record<string, AgentProfile>;

/** A session that already runs takes these tasks itself, so nothing is installed or started. */
export const sessionAgents = {
  desk: { backend: 'pull', sender: 'desk', effect_guarantee: 'opaque' },
} satisfies Record<string, AgentProfile>;

/** Everything that the settings can add. */
export const addableAgents = { ...codingAgents, ...sessionAgents };
