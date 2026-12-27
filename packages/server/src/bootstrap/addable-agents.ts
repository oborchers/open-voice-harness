import type { Store } from '@ovh/core';
import type {
  CapabilityAgent,
  CapabilityChange,
  CodingAgentKind,
  EffectiveConfig,
} from '@ovh/core/contracts';
import { CapabilityConflict } from '../ingress/capabilities';
import { addableAgents, codingAgents, sessionAgents } from './coding-agents';

export type OpenWork = readonly { agent: string; title: string }[];

/** The waiting and taken tasks of running sessions in a working folder. */
export function openSessionWork(store: Store, folder: string): OpenWork {
  return store.mailbox.open(folder).map(({ data: { agent, title } }) => ({ agent, title }));
}

/** New settings must keep the agent of an open task, so the settings say so before saving. */
function removalBlocked(name: string, open: OpenWork): string | undefined {
  const titles = open.filter(({ agent }) => agent === name).map(({ title }) => title);
  if (!titles.length) return;
  const task = `“${titles[0]}”`;
  const which =
    titles.length === 1 ? `the task ${task}` : `${titles.length} tasks, such as ${task},`;
  return `You can’t remove this yet: ${which} still waits or runs here. Ask to cancel it, in its conversation or in a call, then remove the session.`;
}

function installed(name: keyof typeof codingAgents, has: (program: string) => boolean) {
  // Only an agent that npx starts needs it.
  return { detected: has(name), runner: codingAgents[name].command !== 'npx' || has('npx') };
}

/** The agents of the settings list: what this computer has and what is added. */
export function listedAgents(
  config: EffectiveConfig,
  has: (program: string) => boolean,
  open: OpenWork,
): CapabilityAgent[] {
  const { profile } = config.values;
  return (Object.keys(addableAgents) as CodingAgentKind[]).flatMap((name) => {
    const added = profile.agents?.[name];
    const session = Object.hasOwn(sessionAgents, name);
    // A profile file may use the name for another kind of agent, which is not this entry.
    if (session && added && added.backend !== 'pull') return [];
    const origin = config.origins[`profile.agents.${name}.backend`];
    const blocked = removalBlocked(name, open);
    return [
      {
        name,
        ...(name === 'desk'
          ? { detected: true, runner: true, sender: added?.sender ?? name }
          : installed(name, has)),
        ...(added ? { configured: origin?.startsWith('unlock:') ? 'unlock' : 'profile' } : {}),
        handWork: profile.agent_jobs?.agents?.includes(name) ?? false,
        ...(blocked ? { removalBlocked: blocked } : {}),
      } satisfies CapabilityAgent,
    ];
  });
}

export function requireRemovable(change: CapabilityChange, listed: CapabilityAgent[]): void {
  for (const { name, removalBlocked: reason } of listed)
    if (change.agents?.[name] === false && reason) throw new CapabilityConflict(reason);
}
