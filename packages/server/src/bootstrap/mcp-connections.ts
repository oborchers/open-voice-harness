import { parseMcpConnectionPreferences } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import type {
  McpConnectionInput,
  McpConnectionPreferences,
  McpEnabledInput,
  McpSelectionInput,
  McpSource,
} from '@ovh/core/contracts';
import { isLoopback } from '../ingress/security';
import { digest, readLayer, writeLayer } from '../platform/runtime';
import type { configuration } from './configuration';
import { mcpSources } from './mcp-sources';

type Workspace = Pick<ReturnType<typeof configuration>, 'cwd' | 'home' | 'config'>;

function connection(input: McpConnectionInput): McpSource {
  const { server, url, oauth, bearerEnvironment } = input;
  return {
    name: server,
    source: 'settings',
    config: {
      transport: 'http',
      url,
      ...(oauth && { oauth: true }),
      ...(bearerEnvironment && { bearer_token_env_var: bearerEnvironment }),
    },
  };
}

function normalized(input: McpConnectionInput): McpConnectionInput {
  if (!URL.canParse(input.url)) throw new InputError('Enter a valid server address.');
  const url = new URL(input.url);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname)))
    throw new InputError('Use HTTPS or a loopback HTTP address.');
  if (url.username || url.password || url.search || url.hash)
    throw new InputError('Use an address without credentials, a query string, or a fragment.');
  if (input.oauth && input.bearerEnvironment)
    throw new InputError('Choose OAuth or a bearer token from the server environment.');
  return { ...input, url: url.href };
}

function read(path: string): { preferences: McpConnectionPreferences; error: boolean } {
  try {
    return {
      preferences: parseMcpConnectionPreferences(
        readLayer(path) ?? {
          connections: [],
          disabled: [],
        },
      ),
      error: false,
    };
  } catch {
    return { preferences: { connections: [], disabled: [] }, error: true };
  }
}

export function sameMcpSource(left: McpSource | undefined, right: McpSource | undefined): boolean {
  return (
    left?.source === right?.source && JSON.stringify(left?.config) === JSON.stringify(right?.config)
  );
}

export function mcpConnectionRevision({ name, source, config }: McpSource): string {
  return digest.hash(JSON.stringify([name, source, config]));
}

function byName(files: McpSource[], managed: McpConnectionInput[]) {
  return new Map([...managed.map(connection), ...files].map((source) => [source.name, source]));
}

function savedSources(workspace: Workspace, preferences: McpConnectionPreferences) {
  const next = mcpSources(workspace);
  return { ...next, entries: byName(next.allServers, preferences.connections) };
}

function updateConnection(
  preferences: McpConnectionPreferences,
  next: McpConnectionInput,
  existing: McpSource | undefined,
  staged: McpSource | undefined,
): McpConnectionPreferences {
  if ([existing, staged].some((entry) => entry && entry.source !== 'settings'))
    throw new InputError('This server name belongs to a configuration file. Use a different name.');
  return {
    ...preferences,
    ...(!existing && !staged && { selection: { ...preferences.selection, [next.server]: false } }),
    connections: [...preferences.connections.filter(({ server }) => server !== next.server), next],
  };
}

function selectionValue(
  input: McpSelectionInput,
  running: McpSource | undefined,
  next: McpSource | undefined,
): { revision: string | false } | 'missing' | 'changed' {
  if (!running) return 'missing';
  const { selected, revision } = input;
  if (mcpConnectionRevision(running) !== revision || (selected && !sameMcpSource(running, next)))
    return 'changed';
  if (selected && !['http', 'stdio'].includes(running.config.transport)) return 'missing';
  return { revision: selected ? revision : false };
}

/** A name keeps its loaded endpoint for the life of this server process. */
export function workspaceMcpConnections(loaded: Workspace) {
  const path = `${loaded.home}/state/preferences/projects/${digest.hash(loaded.cwd)}.mcp.toml`;
  const files = mcpSources(loaded);
  const { error, preferences: initial } = read(path);
  let preferences = initial;
  const loadedSources = byName(files.allServers, initial.connections);
  const listeners = new Set<() => void>();
  const save = (next: typeof preferences) => {
    if (error) throw new InputError('Repair the saved MCP settings file before making changes.');
    writeLayer(path, next);
    preferences = next;
  };
  const enabled = (name: string) => !preferences.disabled.includes(name);
  const selected = (workspace: Workspace, source: McpSource) => {
    const own = preferences.selection ?? {};
    if (Object.hasOwn(own, source.name)) return own[source.name] === mcpConnectionRevision(source);
    return workspace.config.values.profile.mcp_servers?.includes(source.name) ?? true;
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const saved = (workspace: Workspace) => savedSources(workspace, preferences);
  return {
    path,
    error,
    enabled,
    selected,
    saved,
    loaded: (name: string) => loadedSources.get(name),
    entries: () => [...loadedSources.values()],
    editable: (name: string) => preferences.connections.find((value) => value.server === name),
    sources: (workspace: Workspace) => ({
      ...files,
      servers: [...loadedSources.values()].filter((source) => selected(workspace, source)),
      diagnostics: [
        ...files.diagnostics,
        ...(error ? ['MCP: invalid saved connection settings'] : []),
      ],
    }),
    save(workspace: Workspace, input: McpConnectionInput) {
      const next = normalized(input);
      const existing = loadedSources.get(next.server);
      const staged = saved(workspace).entries.get(next.server);
      save(updateConnection(preferences, next, existing, staged));
      const source = connection(next);
      if (!existing) {
        loadedSources.set(next.server, source);
        changed();
      }
      return !sameMcpSource(loadedSources.get(next.server), source);
    },
    setEnabled(workspace: Workspace, input: McpEnabledInput) {
      const { server, enabled: on } = input;
      if (!loadedSources.has(server) && !saved(workspace).entries.has(server)) return false;
      if (enabled(server) === on) return true;
      const disabled = preferences.disabled.filter((name) => name !== server);
      if (!on) disabled.push(server);
      save({ ...preferences, disabled });
      changed();
      return true;
    },
    setSelected(workspace: Workspace, input: McpSelectionInput) {
      const { server } = input;
      const choice = selectionValue(
        input,
        loadedSources.get(server),
        saved(workspace).entries.get(server),
      );
      if (typeof choice === 'string') return choice;
      save({ ...preferences, selection: { ...preferences.selection, [server]: choice.revision } });
      changed();
      return 'saved';
    },
    watch(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type McpConnections = ReturnType<typeof workspaceMcpConnections>;
