import type { McpReloadedTool } from '@ovh/core/contracts';
import type { McpSettingsControl } from '../ingress/mcp-settings';
import type { ProbeSink } from './mcp-account';
import type { settingsEvents } from './config-audit';
import type { configuration } from './configuration';
import type { McpConnections } from './mcp-connections';

type Reload = McpSettingsControl['reloadTools'];
export interface McpRuntimeSettings {
  reloadMcpTools: Reload;
  mcpStatus(
    name: string,
    enabled: boolean,
  ): { status: string | undefined; tools: McpReloadedTool[] | undefined };
  withdrawMcpTools(name: string): ReturnType<Reload>;
  recordMcpProbe: ProbeSink;
}
interface Shown {
  current(this: void): ReturnType<typeof configuration>;
  connections: McpConnections;
  runtimeUse<R>(this: void, operation: (runtime: McpRuntimeSettings) => R): R | undefined;
}

/** What the page shows of the saved connections. */
function saved({ current, connections }: Shown): string {
  const loaded = current();
  return JSON.stringify(
    [...connections.saved(loaded).entries.values()].map((source) => [
      source,
      connections.enabled(source.name),
      connections.selected(loaded, source),
    ]),
  );
}

/** Saved connections, sign-ins and reloaded catalogs change the page without a configuration. */
export function announcedMcp(
  control: McpSettingsControl,
  { announced, changed }: ReturnType<typeof settingsEvents>,
  shown: Shown,
): McpSettingsControl {
  const saving = <T>(write: () => T) => announced('mcp', () => saved(shown), write);
  const tools = (server: string) =>
    JSON.stringify(shown.runtimeUse((runtime) => runtime.mcpStatus(server, true)) ?? null);
  return {
    ...control,
    save: (input) => saving(() => control.save(input)),
    setEnabled: (input) => saving(() => control.setEnabled(input)),
    setSelected: (input) => saving(() => control.setSelected(input)),
    // A sign-in or sign-out changes no saved connection, so its success is the change.
    async finish(state, callback, owner) {
      const signedIn = await control.finish(state, callback, owner);
      if (signedIn) changed('mcp.sign-in');
      return signedIn;
    },
    async signOut(server) {
      const signedOut = await control.signOut(server);
      if (signedOut === true) changed('mcp.sign-in');
      return signedOut;
    },
    reloadTools: (server, signal) =>
      announced(
        'mcp.tools',
        () => tools(server),
        () => control.reloadTools(server, signal),
      ),
  };
}
