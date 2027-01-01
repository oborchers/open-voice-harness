import type { Store } from '@ovh/core';
import type { ApiOptions } from '../../ingress/api';
import type { RuntimePorts } from '../conversation-runtime';
import type { LaunchOptions, configuration } from '../configuration';
import type { liveRegistry } from '../live-registry';
import type { McpConnections } from '../mcp-connections';
import type { runtimeState } from './state';
import type { activateRuntime } from './assembly';
import type { BrowserResources } from './runtime-api';
import { activeRuntime } from '../active-runtime';
import { announcedAgentModels, announcedCapabilities } from '../capabilities-announced';
import { agentModelControl } from '../agent-model-settings';
import { agentKeys } from '../agent-keys';
import { agentModelStore } from '../agent-model-store';
import { workspaceSecrets } from '../secrets';
import { settingsEvents, type Announced } from '../config-audit';
import type { CanvasGate } from '../../platform/canvas-preview';
import { runtimeCapabilities } from '../capabilities';
import { openSessionWork } from '../addable-agents';
import { setupControl } from '../setup';
import { mcpSettings } from '../mcp-settings';
import { releaseSettings } from '../../platform/release-settings';
import { scheduler } from '../../platform/provider';
import { version } from '../../version';
import { setupApi } from '../setup-api';
import { costWarningSettings } from '../cost-warnings';

type Holder = ReturnType<
  typeof activeRuntime<ReturnType<typeof configuration>, ReturnType<typeof activateRuntime>>
>;

export function serverApi(
  options: LaunchOptions,
  ports: RuntimePorts & {
    preferredAgent: NonNullable<RuntimePorts['preferredAgent']>;
    mcpConnections: McpConnections;
    canvas: CanvasGate;
  },
  parts: {
    loaded: ReturnType<typeof configuration>;
    state: ReturnType<typeof runtimeState>;
    registry: ReturnType<typeof liveRegistry>;
    browserAuth: BrowserResources['browserAuth'];
    origins: Set<string>;
  },
  holder: Holder,
) {
  const { loaded, state, registry, browserAuth, origins } = parts;
  const { store } = state;
  let closed = false;
  let listenerUrl = '';
  const events = settingsEvents(
    store,
    () => apiOptions().conversations?.current() ?? state.session.id,
  );
  const capabilities = runtimeCapabilities(holder, {
    launch: options,
    registry,
    tokens: state.tokens,
    mcpUrl: () => new URL('/mcp', listenerUrl).href,
    audit: events.applied,
    hasProgram: ports.hasProgram,
    preferredAgent: ports.preferredAgent,
    openWork: () => openSessionWork(state.store, holder.current().cwd),
    keys: () => {
      const current = holder.current();
      const secrets = workspaceSecrets(current, ports.secrets);
      return agentKeys(current.home, () => current.config.values.profile, secrets);
    },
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
        events.applied(before, target.config.values);
      };
    },
    open: () => !closed,
  });
  const apiOptions = (): ApiOptions => holder.active()?.apiOptions ?? initialApi;
  const initialApi = setupApi(loaded, state, { registry, origins, browserAuth, setup }, ports);
  initialApi.searchYield = () =>
    new Promise<void>((resume) => (ports.liveScheduler ?? scheduler).after(0, resume));
  const { updates, close: closeSettings } = attachSettings(initialApi, {
    loaded,
    ports,
    holder,
    browserAuth,
    capabilities,
    events,
    usage: store.usage,
  });
  return {
    apiOptions,
    initialApi,
    releases: { watch: updates.watch, notice: updates.notice },
    listening(url: string) {
      listenerUrl = url;
    },
    close() {
      closed = true;
      closeSettings();
    },
  };
}

function announcedCanvas(canvas: CanvasGate, announced: Announced): CanvasGate {
  return {
    ...canvas,
    set: (value) =>
      announced(
        'canvas',
        () => String(canvas.enabled()),
        () => canvas.set(value),
      ),
  };
}

/** The settings pages of the server itself, which every configuration reload keeps. */
function attachSettings(
  initialApi: ApiOptions,
  {
    loaded,
    ports,
    holder,
    browserAuth,
    capabilities,
    events,
    usage,
  }: {
    loaded: ReturnType<typeof configuration>;
    ports: RuntimePorts & { mcpConnections: McpConnections; canvas: CanvasGate };
    holder: Holder;
    browserAuth: BrowserResources['browserAuth'];
    capabilities: ReturnType<typeof runtimeCapabilities>;
    events: ReturnType<typeof settingsEvents>;
    usage: Store['usage'];
  },
) {
  const mcp = mcpSettings(
    holder.current,
    browserAuth,
    () => holder.active()?.runtimes,
    ports.mcpConnections,
    { permissions: capabilities.mcpPermissions, events },
  );
  const updates = releaseSettings(loaded.home, version, {
    request: ports.releaseFetch,
    changed: events.updated,
  });
  initialApi.capabilities = announcedCapabilities(capabilities, events.announced);
  initialApi.agentModels = announcedAgentModels(
    agentModelControl(
      agentModelStore(loaded.home),
      () => holder.active()?.runtimes.current().agentSettings().choices,
    ),
    events.announced,
  );
  initialApi.mcpSettings = mcp.route;
  initialApi.updateSettings = updates;
  initialApi.canvas = announcedCanvas(ports.canvas, events.announced);
  initialApi.costWarnings = costWarningSettings(loaded, usage);
  const close = () => {
    mcp.close();
    updates.close();
  };
  return { updates, close };
}
