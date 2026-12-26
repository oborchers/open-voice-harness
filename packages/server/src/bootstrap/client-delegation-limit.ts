import { agentDefinitions } from '@ovh/agents';
import type { RuntimeConfig } from '@ovh/core/contracts';
import type { ClientDelegationLimit } from '@ovh/core';
import { hostedSearch } from '@ovh/live';
import { builtinDefinitions } from '@ovh/tools';
import { agentJobTargetAllowed } from './agent-jobs';
import { instructionReaderDefinition } from './instruction-reader';

type Profile = RuntimeConfig['profile'];
const handOffs = ['agent_submit', 'agent_working_folder'];

/**
 * TRANSITION CODE for the update from v0.14.0, see previous-release.ts in core.
 *
 * Keeps what v0.14.0 allowed a profile with client delegation: reading tools, other tools only
 * where the tool list names them, and handoffs only to allowed agents. The limit is the tool list,
 * which every path already obeys. It ends when the user deletes the old lines. Without that mode,
 * `voice_agent_targets` blocked nothing and is dropped.
 */
export function keepClientDelegationLimit(
  profile: Profile,
  limit: ClientDelegationLimit | undefined,
  warn: (message: string) => void,
): void {
  const targets = profile.voice_agent_targets;
  delete profile.voice_agent_targets;
  if (!limit) {
    if (targets) warn('Ignoring profile.voice_agent_targets. You can delete it.');
    return;
  }
  const agents = Object.keys(profile.agents ?? {});
  const blocked = agents.filter((agent) =>
    targets && Object.hasOwn(targets, agent)
      ? targets[agent] !== true
      : !agentJobTargetAllowed(profile, agent),
  );
  const noHandOffs = limit.readOnly || blocked.length === agents.length;
  const enabled = grantedTools(profile, limit.readOnly).filter(
    (name) => !noHandOffs || !handOffs.includes(name),
  );
  profile.tools = { ...profile.tools, enabled };
  // Client delegation offered no search of the voice provider.
  if (profile.tools.search_backend === hostedSearch.backend)
    profile.tools.search_backend = 'disabled';
  if (blocked.length)
    profile.voice_agent_targets = Object.fromEntries(blocked.map((agent) => [agent, false]));
  warn(
    `Client delegation was removed. To allow no more than before, only reading tools and the ones in tools.enabled stay on, also with another voice provider selected. Delete delegation from [${limit.block}] to lift this limit.`,
  );
}

function grantedTools(profile: Profile, readOnly: boolean): string[] {
  const reading = [...builtinDefinitions, ...agentDefinitions, instructionReaderDefinition(1)]
    .filter(({ name, effect }) => effect === 'read' && !handOffs.includes(name))
    .map(({ name }) => name);
  const listed = profile.tools?.enabled;
  if (!listed) return reading;
  return readOnly ? listed.filter((name) => reading.includes(name)) : listed;
}
