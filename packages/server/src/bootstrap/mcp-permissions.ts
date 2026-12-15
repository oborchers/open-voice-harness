import type { EffectiveConfig, McpToolPermissions } from '@ovh/core/contracts';
import type { configuration } from './configuration';
import type { LiveRegistry } from './live-registry';

type Loaded = ReturnType<typeof configuration>;
export function toolSettingsLocked(config: EffectiveConfig): boolean {
  const origin = config.origins['profile.tools.enabled'] ?? '';
  return /^(profile:project|project|command-line)/.test(origin);
}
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
  const voice = (name: string, reads = false): Exclude<McpToolPermissions['call'], 'pending'> => {
    if (!resolved || !resolved.offerTools) return 'unavailable';
    const client = resolved.needsDispatcher;
    if (client && !reads && resolved.readOnlyTools) return 'unavailable';
    return (enabled?.includes(name) ?? (!client || reads)) ? 'allowed' : 'missing';
  };
  return {
    discover:
      (enabled?.includes('mcp_discover') ?? true) ? ('allowed' as const) : ('missing' as const),
    call: voice('mcp_call'),
    result: voice('mcp_result', true),
    tasks: voice('mcp_tasks'),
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
      result: pending(active.result, next.result),
      tasks: pending(active.tasks, next.tasks),
      scope,
      locked: toolSettingsLocked(saved.config),
      ...(busy && { busy }),
    };
  } catch {
    return { ...active, scope, locked: true };
  }
}
