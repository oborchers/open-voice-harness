import type { RuntimeConfig } from '@ovh/core/contracts';
import type { ProviderUse, SecretSlot } from '../ingress/provider-credentials';
import type { AgentKeys } from './agent-keys';
import { agentKeyVariables } from './coding-agents';

type Profile = RuntimeConfig['profile'];

/** Names that OVH sets itself, as the profile schema reserves them. */
const reserved = /^(?:OVH_|CODEX_CONFIG$)/i;
const requested = /^agent\.(.+)\.([A-Za-z_][A-Za-z0-9_]*)$/;

/** Only an agent that runs as a process of its own can be given a variable. */
function processAgent(profile: Profile, name: string) {
  const agents = profile.agents ?? {};
  return Object.hasOwn(agents, name) && agents[name]!.backend === 'acp' ? agents[name] : undefined;
}

/** The key rows of every agent: what is configured, plus what a known agent can use. */
export function agentKeyList(profile: Profile, keys: AgentKeys) {
  // 1Password and server variables cannot take a new entry: only declared references work there.
  const creates = !['op', 'env'].includes(profile.secret_store ?? 'bun');
  const slots = new Map<string, SecretSlot>();
  const uses = new Map<string, ProviderUse>();
  for (const name of Object.keys(profile.agents ?? {})) {
    const agent = processAgent(profile, name);
    if (!agent) continue;
    const configured = { ...keys.added(name), ...agent.env_secrets };
    const suggested = creates ? agentKeyVariables(agent) : [];
    const variables = new Set([...Object.keys(configured), ...suggested]);
    for (const variable of variables) {
      const reference = `agent.${name}.${variable}`;
      slots.set(reference, keys.slot(name, variable, agent.env_secrets));
      uses.set(reference, {
        provider: name,
        use: 'Agent key',
        slot: variable,
        agent: name,
        optional: !Object.hasOwn(configured, variable),
      });
    }
  }
  /** A variable that is not listed. Naming one is as powerful as a command. */
  const custom = (reference: string): SecretSlot | undefined => {
    const [, name, variable] = requested.exec(reference) ?? [];
    const agent = name ? processAgent(profile, name) : undefined;
    if (!agent || !variable || reserved.test(variable)) return;
    return { ...keys.slot(name!, variable, agent.env_secrets), localOnly: true };
  };
  return { slots, uses, naming: creates ? { custom } : {} };
}
