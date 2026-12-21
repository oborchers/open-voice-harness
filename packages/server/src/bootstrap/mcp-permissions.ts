import type { EffectiveConfig, LiveTool, McpToolPermissions } from '@ovh/core/contracts';
import { agentDefinitions } from '@ovh/agents';
import { mcpDefinitions } from '@ovh/tools';
import { clientToolAllowed } from './client-policy';
import type { configuration } from './configuration';
import type { LiveRegistry } from './live-registry';

type Loaded = ReturnType<typeof configuration>;
export function toolSettingsLocked(config: EffectiveConfig): boolean {
  const origin = config.origins['profile.tools.enabled'] ?? '';
  return /^(profile:project|project|command-line)/.test(origin);
}
type McpGrant = 'mcp_call' | 'status';

function granted(
  {
    config: {
      values: { profile },
    },
  }: Loaded,
  registry: LiveRegistry,
) {
  const enabled = profile.tools?.enabled;
  const resolved = profile.live.adapter && registry.resolveLive(profile).resolved;
  // The same decision that builds the call's tool catalog, so Settings cannot disagree with it.
  const voice = (name: McpGrant): Exclude<McpToolPermissions['call'], 'pending'> => {
    if (!resolved || !resolved.offerTools) return 'unavailable';
    if (!resolved.needsDispatcher) return (enabled?.includes(name) ?? true) ? 'allowed' : 'missing';
    const tool: LiveTool | undefined =
      name === 'mcp_call'
        ? mcpDefinitions.mcp_call
        : agentDefinitions.find((definition) => definition.name === name);
    if (!tool) return 'unavailable';
    if (clientToolAllowed(profile, tool, resolved.readOnlyTools)) return 'allowed';
    return resolved.readOnlyTools ? 'unavailable' : 'missing';
  };
  return {
    discover:
      (enabled?.includes('mcp_discover') ?? true) ? ('allowed' as const) : ('missing' as const),
    call: voice('mcp_call'),
    status: voice('status'),
  };
}

function pending<T extends string>(current: T, saved: T) {
  return current === 'missing' && saved === 'allowed' ? ('pending' as const) : current;
}

export function mcpToolPermissions(
  running: Loaded,
  desired: () => Loaded,
  registry: LiveRegistry,
  busy: string | undefined,
): McpToolPermissions {
  const active = granted(running, registry);
  const scope = running.workspace ? 'working-folder' : 'profile';
  try {
    const saved = desired();
    const next = granted(saved, registry);
    return {
      call: pending(active.call, next.call),
      discover: pending(active.discover, next.discover),
      status: pending(active.status, next.status),
      scope,
      locked: toolSettingsLocked(saved.config),
      ...(busy && { busy }),
    };
  } catch {
    return { ...active, scope, locked: true };
  }
}
