import type { McpServerStatus, McpSettings, McpSource } from '@ovh/core/contracts';
import { mcpRuntime } from '../platform/mcp-runtime';
import { mcpGrantProbeWaitMs } from '../platform/mcp-grant-lock';
import { settingsDisplayPath, sourceDisplayPath } from '../platform/source-locations';
import type { configuration } from './configuration';
import { accountStatus, type ProbeSink } from './mcp-account';
import { mcpConnectionRevision, sameMcpSource, type McpConnections } from './mcp-connections';

type Loaded = ReturnType<typeof configuration>;
type Source = NonNullable<McpServerStatus['source']>;
interface McpView {
  status: string | undefined;
  tools: McpServerStatus['tools'];
}

export function mcpTarget(source: McpSource | undefined): string | undefined {
  const config = source?.config;
  if (config?.transport === 'stdio') return config.command?.split(/[/\\]/).at(-1);
  if (config?.transport !== 'http' || !config.url || !URL.canParse(config.url)) return;
  const url = new URL(config.url);
  return url.origin + url.pathname + (url.search ? '?…' : '');
}

function targets(running: McpSource | undefined, saved: McpSource | undefined, canManage: boolean) {
  const activeTarget = mcpTarget(running);
  const savedTarget = mcpTarget(saved);
  const savedRevision =
    canManage && saved?.config.transport === 'http' && savedTarget
      ? mcpConnectionRevision(saved)
      : undefined;
  return {
    ...(activeTarget !== undefined && { activeTarget }),
    ...(savedTarget !== undefined && { savedTarget }),
    ...(savedRevision && { savedRevision }),
  };
}

function selectionState(
  running: McpSource | undefined,
  next: McpSource | undefined,
  isSelected: (source: McpSource) => boolean,
  canSelect: boolean,
) {
  const selected = running !== undefined && isSelected(running);
  const selectedAfterRestart = next !== undefined && isSelected(next);
  const restartRequired = !sameMcpSource(running, next);
  return {
    selected,
    restartRequired,
    ...(running &&
      canSelect &&
      (selected || !restartRequired) && {
        selectionRevision: mcpConnectionRevision(running),
      }),
    ...(selectedAfterRestart !== selected && { selectedAfterRestart }),
  };
}

export async function listMcpSettings(
  loaded: Loaded,
  connections: McpConnections,
  browser: {
    canManage: boolean;
    view(name: string, enabled: boolean): McpView | undefined;
    record?: ProbeSink;
  },
): Promise<McpSettings> {
  const saved = connections.saved(loaded);
  const active = connections.sources(loaded);
  const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`, undefined, mcpGrantProbeWaitMs);
  const paths = { ...active.paths, ...saved.paths, settings: connections.path };
  const display = (path: string, source: string) =>
    source === 'settings'
      ? settingsDisplayPath(loaded, path)
      : sourceDisplayPath(loaded, path, source);
  const entries = new Map(
    [...connections.entries(), ...saved.entries.values()].map((source) => [source.name, source]),
  );
  async function row([name, entry]: [string, McpSource]): Promise<McpServerStatus> {
    const running = connections.loaded(name);
    const next = saved.entries.get(name);
    const source = entry.source as Source;
    const enabled = connections.enabled(name);
    const selection = selectionState(
      running,
      next,
      (source) => connections.selected(loaded, source),
      browser.canManage && !connections.error,
    );
    const { selected } = selection;
    const view = browser.view(name, enabled && selected);
    const status = await accountStatus(
      running ?? entry,
      runtime,
      { sourcePath: display(paths[source]!, source), selected },
      selected && enabled && running?.source !== 'settings'
        ? undefined
        : { status: enabled ? view?.status : undefined },
      browser.record,
    );
    const editable =
      browser.canManage && source === 'settings' ? connections.editable(name) : undefined;
    return {
      ...status,
      source,
      enabled,
      ...selection,
      ...(editable && { editable }),
      ...targets(running, next, browser.canManage),
      ...(view?.tools && { tools: view.tools }),
    };
  }
  return {
    servers: await Promise.all([...entries].map(row)),
    configFiles: Object.entries(paths).map(([source, path]) => display(path, source)),
    configError: connections.error || saved.diagnostics.length > 0,
    profileFile: settingsDisplayPath(loaded, loaded.profileFile),
    canManage: browser.canManage,
  };
}
