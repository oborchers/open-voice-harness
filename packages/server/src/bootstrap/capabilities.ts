import type { Tokens } from '@ovh/core';
import type {
  CapabilityAgent,
  CapabilityChange,
  CapabilitySearch,
  CapabilitySettings,
  CodingAgentKind,
  CodingAgentTokenChange,
  EffectiveConfig,
  McpToolPermissions,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import { hostedSearch, searchChoices } from '@ovh/live';
import type { McpTools } from '@ovh/tools';
import { requireEffectGuarantee } from '@ovh/core';
import { codingAgents } from './coding-agents';
import { RuntimeLost } from './active-runtime';
import { CapabilityConflict, type CapabilityControl } from '../ingress/capabilities';
import { findProgram, newToken, writeLayer } from '../platform/runtime';
import { configuration, unlockHeader, type LaunchOptions } from './configuration';
import { updateWorkspaceSettings } from './workspace-settings';
import type { LiveRegistry } from './live-registry';
import {
  answerTools,
  mcpToolGrants,
  readingTool,
  skillToggleTools,
  toggleTools,
  unlockLayer,
  type LayerChange,
  type OfferedTool,
} from './unlock-layer';
import { agentSettingsTargets, checkAgent, type AgentSettingsRuntime } from './agent-settings';
import { mcpToolPermissions, toolSettingsLocked } from './mcp-permissions';

type Profile = RuntimeConfig['profile'];

export interface CapabilityOptions {
  launch: LaunchOptions;
  registry: LiveRegistry;
  tokens: Tokens;
  active(): EffectiveConfig;
  offered(): OfferedTool[];
  busy(): string | undefined;
  reload(): void;
  agentRuntime(): AgentSettingsRuntime | undefined;
  agentTargets(): NonNullable<CapabilitySettings['agentTargets']>;
  preferredAgent: { name: string | null };
  mcpUrl(): string;
  hasProgram?: ((name: string) => boolean) | undefined;
  /** Deletes the keys that the settings stored for a removed agent. */
  forgetKeys(agent: string): Promise<void>;
}

function higher(config: EffectiveConfig, prefix: string): boolean {
  return Object.entries(config.origins).some(
    ([key, origin]) =>
      key.startsWith(prefix) && /^(profile:project|project|command-line)/.test(origin),
  );
}

function locked(config: EffectiveConfig): CapabilitySettings['locked'] {
  const prefixes = {
    agents: 'profile.agents.',
    search: 'profile.tools.search',
    handWork: 'profile.agent_jobs.agents',
  } as const;
  const sections: CapabilitySettings['locked'] = (
    Object.keys(prefixes) as (keyof typeof prefixes)[]
  ).filter((key) => higher(config, prefixes[key]));
  return toolSettingsLocked(config) ? ['tools', ...sections] : sections;
}

function clientDelegation(profile: Profile, registry: LiveRegistry): boolean {
  try {
    return registry.resolveLive(profile).resolved.needsDispatcher === true;
  } catch {
    return false;
  }
}

/** Adapter options can add hosted search on their own, whatever the tool settings say. */
function adapterSearch({ live }: Profile): boolean {
  return JSON.stringify(live.adapters?.[live.adapter ?? ''] ?? {}).includes('"web_search"');
}

export function searchMode(profile: Profile): CapabilitySearch['mode'] {
  const mode = toolSearchMode(profile);
  return mode === 'off' && adapterSearch(profile) ? 'custom' : mode;
}

function toolSearchMode({ tools }: Profile): CapabilitySearch['mode'] {
  if (tools?.enabled && !tools.enabled.includes('web_search')) return 'off';
  if (tools?.search_backend === hostedSearch.backend) return 'hosted';
  if (tools?.search) return tools.search.provider === 'mcp' ? 'custom' : 'builtin';
  return !tools?.search_backend || tools.search_backend === 'disabled' ? 'off' : 'custom';
}

function hostedUnavailable(profile: Profile, registry: LiveRegistry): string | undefined {
  try {
    if (registry.resolveLive(profile).resolved.hostedTools.includes('web_search')) return;
  } catch {
    return 'Choose a working voice provider first.';
  }
  return hostedSearch.unavailable;
}

function search(profile: Profile, registry: LiveRegistry): CapabilitySearch {
  const mode = searchMode(profile);
  const local = profile.tools?.search;
  const unavailable = hostedUnavailable(profile, registry);
  return {
    mode,
    choices: searchChoices.map((choice) => ({ ...choice })),
    ...(mode !== 'off' && local
      ? {
          provider: local.provider,
          ...(local.base_url ? { base_url: local.base_url } : {}),
          ...(local.api_key ? { api_key: local.api_key } : {}),
        }
      : {}),
    ...(unavailable ? { hostedUnavailable: unavailable } : {}),
  };
}

function agents(config: EffectiveConfig, has: (name: string) => boolean): CapabilityAgent[] {
  const { profile } = config.values;
  return (Object.keys(codingAgents) as CodingAgentKind[]).map((name) => {
    const origin = config.origins[`profile.agents.${name}.backend`];
    return {
      name,
      detected: has(name),
      runner: has('npx'),
      ...(profile.agents?.[name]
        ? { configured: origin?.startsWith('unlock:') ? 'unlock' : 'profile' }
        : {}),
      handWork: profile.agent_jobs?.agents?.includes(name) ?? false,
    };
  });
}

function capabilitySections({ values }: EffectiveConfig): string {
  const {
    tools,
    agents: configured,
    agent_jobs: jobs,
    voice_agent_targets: targets,
  } = values.profile;
  return JSON.stringify([tools, configured, jobs, targets]);
}

export function capabilityTools<T extends string>(
  profile: Profile,
  readingByDefault: boolean,
  names: readonly T[],
) {
  const enabled = profile.tools?.enabled;
  return names.map((name) => ({
    name,
    enabled: enabled?.includes(name) ?? (!readingByDefault || readingTool(name)),
  }));
}

function current(options: CapabilityOptions): CapabilitySettings {
  const { config, unlock } = configuration(options.launch);
  const { profile } = config.values;
  const enabled = profile.tools?.enabled;
  const readingByDefault = clientDelegation(profile, options.registry);
  const busy = options.busy();
  const has = options.hasProgram ?? findProgram;
  return {
    file: unlock.path,
    pending: capabilitySections(config) !== capabilitySections(options.active()),
    ...(busy ? { busy } : {}),
    tools: capabilityTools(profile, readingByDefault, toggleTools),
    skillTools: capabilityTools(profile, readingByDefault, skillToggleTools),
    allTools: !enabled,
    agents: agents(config, has),
    agentTargets: options.agentTargets(),
    preferredAgent: options.agentRuntime()?.preferredAgent() ?? null,
    otherAgents: Object.keys(profile.agents ?? {}).filter(
      (name) => !Object.hasOwn(codingAgents, name),
    ),
    search: search(profile, options.registry),
    locked: locked(config),
    mcpUrl: options.mcpUrl(),
    tokens: options.tokens.list(),
  };
}

/** The checks a restart would run, so a saved choice never blocks the next start. */
function validate(profile: Profile, registry: LiveRegistry): void {
  registry.validateProfiles(profile);
  for (const agent of Object.values(profile.agents ?? {}))
    requireEffectGuarantee(
      agent.effect_guarantee ?? 'opaque',
      agent.minimum_effect_guarantee ?? profile.minimum_effect_guarantee,
    );
}

/** Higher layers can shadow a choice. Saving it would only pretend to work. */
function tookEffect(profile: Profile, change: CapabilityChange): boolean {
  const enabled = profile.tools?.enabled;
  const same = (entries: object | undefined, actual: (name: string) => boolean) =>
    Object.entries(entries ?? {}).every(([name, on]) => actual(name) === on);
  return (
    same(change.tools, (name) => enabled?.includes(name) ?? true) &&
    mcpToolGrants(change.tools ?? {}).every((name) => enabled?.includes(name) ?? true) &&
    same(change.agents, (name) => Boolean(profile.agents?.[name])) &&
    same(change.handWork, (name) => profile.agent_jobs?.agents?.includes(name) ?? false) &&
    same(change.voiceWork, (name) => profile.voice_agent_targets?.[name] === true) &&
    (!change.search || searchMode(profile) === change.search.mode)
  );
}

/** Validates the resulting profile before the layer is written. */
function save(options: CapabilityOptions, change: LayerChange): void {
  const { config, unlock, workspace } = configuration(options.launch);
  const layer = unlockLayer(
    {
      profile: config.values.profile,
      layer: unlock.layer ?? { config_version: 1 },
      offered: options.offered(),
      connected: options.tokens.list().length > 0,
      readingByDefault: clientDelegation(config.values.profile, options.registry),
    },
    change,
  );
  let next: EffectiveConfig;
  try {
    next = configuration(options.launch, undefined, layer).config;
    validate(next.values.profile, options.registry);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'invalid configuration';
    throw new CapabilityConflict(`This change does not fit your profile: ${reason}`);
  }
  if (!('answers' in change) && !tookEffect(next.values.profile, change))
    throw new CapabilityConflict(
      'Another part of your configuration overrides this setting, such as a project profile, the command line or adapter options. Change it there.',
    );
  if (workspace)
    updateWorkspaceSettings(workspace.path, (settings) => {
      settings.layers.unlock = layer;
    });
  else writeLayer(unlock.path, layer, unlockHeader);
}

function changeToken(tokens: Tokens, change: CodingAgentTokenChange): string | undefined {
  try {
    if (change.action === 'create') {
      const token = newToken();
      tokens.register(token, change.sender, change.submit);
      return token;
    }
    if (change.action === 'rotate') {
      const token = newToken();
      tokens.rotate(change.id, token);
      return token;
    }
    tokens.revoke(change.id);
  } catch (error) {
    throw new CapabilityConflict(error instanceof Error ? error.message : 'Token refused');
  }
}

function requireAddable(change: CapabilityChange, available: CapabilityAgent[]): void {
  for (const { name, detected, runner } of available) {
    if (!change.agents?.[name] || (detected && runner)) continue;
    throw new CapabilityConflict(
      detected
        ? 'Adding an agent needs npx. Install Node.js, then restart OVH.'
        : `${name} was not found on this computer's PATH.`,
    );
  }
}

/** A removed agent leaves no key behind. */
async function forgetRemoved(options: CapabilityOptions, change: CapabilityChange): Promise<void> {
  for (const [name, on] of Object.entries(change.agents ?? {})) {
    if (on) continue;
    try {
      await options.forgetKeys(name);
    } catch {
      throw new CapabilityConflict(
        `${name} was removed, but its stored key could not be deleted. Check the key store.`,
      );
    }
  }
}

function capabilityControl(options: CapabilityOptions): CapabilityControl {
  const get = () => current(options);
  const applyWhenIdle = (): CapabilitySettings => {
    const settings = get();
    if (!settings.pending || settings.busy) return settings;
    options.reload();
    return get();
  };
  const applied = (): CapabilitySettings => {
    try {
      return applyWhenIdle();
    } catch {
      return get();
    }
  };
  /** A connected agent may ask questions, so the voice must be able to answer them. */
  const keepAnswerable = () => {
    const enabled = configuration(options.launch).config.values.profile.tools?.enabled;
    if (!enabled || answerTools.every((tool) => enabled.includes(tool))) return;
    save(options, { answers: true });
  };
  return {
    get,
    check: (name) =>
      checkAgent(
        options.agentRuntime(),
        options.agentTargets().find((target) => target.name === name),
      ),
    select(name) {
      if (
        name !== null &&
        !options.agentTargets().some((target) => target.name === name && target.voice === 'allowed')
      )
        throw new CapabilityConflict(
          'Choose an agent that can receive work on the current voice route.',
        );
      options.preferredAgent.name = name;
      return get();
    },
    set(change) {
      requireAddable(change, get().agents);
      save(options, change);
      return applyWhenIdle();
    },
    forget: (change) => forgetRemoved(options, change),
    apply() {
      const busy = options.busy();
      if (busy) throw new CapabilityConflict(`${busy} Apply again when it has finished.`);
      options.reload();
      return get();
    },
    token(change) {
      // Fallible profile work comes first, so an issued token always reaches the operator.
      if (change.action === 'create') keepAnswerable();
      const token = changeToken(options.tokens, change);
      return {
        settings: applied(),
        ...(token ? { token } : {}),
      };
    },
  };
}

interface CapabilityHolder {
  current(): ReturnType<typeof configuration>;
  active():
    | {
        runtimes: {
          id(): SessionId;
          busy(): string | undefined;
          current(): {
            services: { tools: { modelDefinitions(): OfferedTool[] }; mcp: McpTools };
            agentSettings(): AgentSettingsRuntime;
          };
        };
      }
    | undefined;
  reload(): void;
}

function reloadRetainingResults(holder: CapabilityHolder): void {
  const previous = holder.active()?.runtimes;
  const owner = previous?.id();
  const transfer = previous?.current().services.mcp.retainResults();
  try {
    holder.reload();
  } finally {
    const current = holder.active()?.runtimes;
    if (current && current !== previous && current.id() === owner)
      transfer?.(current.current().services.mcp);
  }
}

/** Binds the settings to the running server. */
export function runtimeCapabilities(
  holder: CapabilityHolder,
  options: Pick<
    CapabilityOptions,
    'launch' | 'registry' | 'tokens' | 'mcpUrl' | 'hasProgram' | 'preferredAgent' | 'forgetKeys'
  > & {
    audit?: (before: EffectiveConfig['values'], after: EffectiveConfig['values']) => void;
  },
): CapabilityControl & { mcpPermissions: (canManage: boolean) => McpToolPermissions } {
  const agentRuntime = () => holder.active()?.runtimes.current().agentSettings();
  const busy = () => holder.active()?.runtimes.busy();
  const control = capabilityControl({
    ...options,
    agentRuntime,
    agentTargets: () => {
      const runtime = agentRuntime();
      return runtime ? agentSettingsTargets(holder.current(), runtime) : [];
    },
    active: () => holder.current().config,
    offered: () => holder.active()?.runtimes.current().services.tools.modelDefinitions() ?? [],
    busy,
    reload: () => {
      try {
        const before = holder.current().config.values;
        reloadRetainingResults(holder);
        options.audit?.(before, holder.current().config.values);
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        const state =
          error instanceof RuntimeLost
            ? 'The previous settings could not be started again. Restart OVH.'
            : 'The previous settings are still running.';
        throw new CapabilityConflict(`Saved, but not applied: ${reason}. ${state}`);
      }
    },
  });
  return {
    ...control,
    mcpPermissions: (canManage) =>
      mcpToolPermissions(
        holder.current(),
        () => (canManage ? configuration(options.launch) : holder.current()),
        options.registry,
        busy(),
      ),
  };
}
