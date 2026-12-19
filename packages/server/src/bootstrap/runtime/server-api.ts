import type { ApiOptions } from '../../ingress/api';
import type { RuntimePorts } from '../conversation-runtime';
import type { LaunchOptions, configuration } from '../configuration';
import type { liveRegistry } from '../live-registry';
import type { McpConnections } from '../mcp-connections';
import type { runtimeState } from './state';
import type { activateRuntime } from './assembly';
import type { BrowserResources } from './runtime-api';
import { activeRuntime } from '../active-runtime';
import { auditConfig } from '../config-audit';
import { runtimeCapabilities } from '../capabilities';
import { setupControl } from '../setup';
import { mcpSettings } from '../mcp-settings';
import { releaseSettings } from '../../platform/release-settings';
import { scheduler } from '../../platform/provider';
import { version } from '../../version';
import { setupApi } from '../setup-api';
import { costWarningSettings } from '../cost-warnings';

export function serverApi(
  options: LaunchOptions,
  ports: RuntimePorts & {
    preferredAgent: NonNullable<RuntimePorts['preferredAgent']>;
    mcpConnections: McpConnections;
  },
  parts: {
    loaded: ReturnType<typeof configuration>;
    state: ReturnType<typeof runtimeState>;
    registry: ReturnType<typeof liveRegistry>;
    browserAuth: BrowserResources['browserAuth'];
    origins: Set<string>;
  },
  holder: ReturnType<
    typeof activeRuntime<ReturnType<typeof configuration>, ReturnType<typeof activateRuntime>>
  >,
) {
  const { loaded, state, registry, browserAuth, origins } = parts;
  const { store } = state;
  let closed = false;
  let listenerUrl = '';
  const recordConfigChange = (before: unknown, after: unknown) =>
    auditConfig(store, apiOptions().conversations?.current() ?? state.session.id, before, after);
  const capabilities = runtimeCapabilities(holder, {
    launch: options,
    registry,
    tokens: state.tokens,
    mcpUrl: () => new URL('/mcp', listenerUrl).href,
    audit: recordConfigChange,
    hasProgram: ports.hasProgram,
    preferredAgent: ports.preferredAgent,
  });
  const setup = setupControl({
    launch: options,
    home: loaded.home,
    registry,
    ports,
    profile: () => apiOptions().config.values.profile,
    prepare(target) {
      const activate = holder.prepare(target);
      return () => {
        const before = holder.current().config.values;
        activate();
        recordConfigChange(before, target.config.values);
      };
    },
    open: () => !closed,
  });
  const apiOptions = (): ApiOptions => holder.active()?.apiOptions ?? initialApi;
  const mcp = mcpSettings(
    holder.current,
    browserAuth,
    () => holder.active()?.runtimes,
    ports.mcpConnections,
    capabilities.mcpPermissions,
  );
  const updates = releaseSettings(loaded.home, version, ports.releaseFetch);
  const initialApi = setupApi(loaded, state, { registry, origins, browserAuth, setup }, ports);
  initialApi.searchYield = () =>
    new Promise<void>((resume) => (ports.liveScheduler ?? scheduler).after(0, resume));
  initialApi.capabilities = capabilities;
  initialApi.mcpSettings = mcp.route;
  initialApi.updateSettings = updates;
  initialApi.costWarnings = costWarningSettings(loaded, store.usage);
  return {
    apiOptions,
    initialApi,
    listening(url: string) {
      listenerUrl = url;
    },
    close() {
      closed = true;
      mcp.close();
      updates.close();
    },
  };
}
