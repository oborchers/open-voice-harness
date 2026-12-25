import type { AgentTasks } from '@ovh/core';
import type { AgentCheck, AgentSettingsTarget } from '@ovh/core/contracts';
import type { configuration } from './configuration';
import { voiceAgentTargetAllowed } from './client-policy';
import { voiceToolCatalog } from './voice';
import type { AgentChoiceSource } from './agent-model-settings';

type Loaded = ReturnType<typeof configuration>;
type Route = {
  profile: Loaded['config']['values']['profile'];
  catalog: Parameters<typeof voiceToolCatalog>[1];
};
export interface AgentSettingsRuntime extends Route {
  agents: Pick<AgentTasks, 'inspect'>;
  choices: ReadonlyMap<string, AgentChoiceSource>;
  preferredAgent(): string | null;
}

function source(loaded: Loaded, key: string, fallback: string): string {
  const origin = loaded.config.origins[key];
  if (!origin || origin === 'defaults') return fallback;
  if (origin.startsWith('profile:global:'))
    return loaded.workspace ? 'Imported profile settings' : 'Profile settings';
  if (origin.startsWith('profile:project:'))
    return loaded.workspace ? 'Imported project profile settings' : 'Project profile settings';
  if (origin.startsWith('unlock:'))
    return loaded.workspace ? 'Settings for this working folder' : 'Settings';
  if (origin === 'project') return 'Project configuration';
  if (origin === 'global') return 'Global configuration';
  return origin;
}

function voiceAccess({ profile, catalog }: Route) {
  const { needsDispatcher, offerTools, readOnlyTools } = catalog.resolved;
  const submit = catalog.definitions().find(({ name }) => name === 'agent_submit');
  const canEnable = Boolean(
    needsDispatcher &&
    offerTools &&
    !readOnlyTools &&
    submit &&
    profile.tools?.enabled?.includes('agent_submit'),
  );
  const offered = voiceToolCatalog(profile, catalog).tools;
  const has = (operation: string) => offered.some((tool) => tool.name === operation);
  return {
    dispatcher: canEnable,
    has,
    canSubmit: (name: string) =>
      Object.hasOwn(profile.agents ?? {}, name) &&
      has('agent_submit') &&
      (!needsDispatcher || voiceAgentTargetAllowed(profile, name)),
  };
}

export function activePreferredAgent(
  preference: { name: string | null } | undefined,
  route: Route,
) {
  if (!preference?.name) return null;
  if (!voiceAccess(route).canSubmit(preference.name)) preference.name = null;
  return preference.name;
}

type Inspected = NonNullable<ReturnType<AgentSettingsRuntime['agents']['inspect']>>;

function availableActions(target: Inspected, has: (tool: string) => boolean) {
  const { capabilities, workingFolder } = target;
  const answers = has('answer');
  const actions: AgentSettingsTarget['actions'] = [];
  if (capabilities.steer && answers) actions.push('follow-up');
  if (capabilities.inputRequests && answers) actions.push('questions');
  if (capabilities.permissions && answers) actions.push('permissions');
  if (capabilities.cancel && has('agent_cancel') && answers) actions.push('cancel');
  if (workingFolder && has('agent_working_folder')) actions.push('working-folder');
  return actions;
}

export function agentSettingsTargets(loaded: Loaded, runtime: AgentSettingsRuntime) {
  const { profile } = runtime;
  const access = voiceAccess(runtime);
  return Object.keys(profile.agents ?? {}).flatMap((name) => {
    const target = runtime.agents.inspect(name);
    if (!target) return [];
    const allowed = access.canSubmit(name);
    const { workingFolder } = target;
    const permissionKey = `profile.voice_agent_targets.${name}`;
    return [
      {
        name,
        source: source(loaded, `profile.agents.${name}.backend`, 'Configuration'),
        ...(workingFolder
          ? {
              workingFolder,
              folderSource: source(loaded, `profile.agents.${name}.cwd`, 'OVH working folder'),
            }
          : {}),
        executionRoute: target.executionRoute,
        recovery: target.capabilities.recovery,
        voice: allowed ? 'allowed' : access.dispatcher ? 'ask-to-enable' : 'disabled',
        ...(access.dispatcher
          ? {
              voiceWork: voiceAgentTargetAllowed(profile, name),
              voiceWorkLocked: /^(profile:project|project|command-line)/.test(
                loaded.config.origins[permissionKey] ?? '',
              ),
              inheritsHandWork: !Object.hasOwn(profile.voice_agent_targets ?? {}, name),
            }
          : {}),
        handWork: profile.agent_jobs?.agents?.includes(name) ?? false,
        check: Boolean(target.check),
        actions: allowed ? availableActions(target, access.has) : [],
      } satisfies AgentSettingsTarget,
    ];
  });
}

export async function checkAgent(
  runtime: AgentSettingsRuntime | undefined,
  target: AgentSettingsTarget | undefined,
): Promise<AgentCheck> {
  if (target?.voice !== 'allowed')
    return {
      status: 'blocked',
      detail:
        'This agent cannot receive work on the current voice route. Apply pending settings or enable voice handoffs first.',
    };
  const check = runtime?.agents.inspect(target.name)?.check;
  if (!check)
    return {
      status: 'unsupported',
      detail: 'This adapter has no connection check that can run without submitting work.',
    };
  try {
    return { status: 'passed', detail: await check() };
  } catch {
    return {
      status: 'failed',
      detail:
        'The adapter did not complete the connection check. Check the launcher and usual working folder, then try again.',
    };
  }
}
