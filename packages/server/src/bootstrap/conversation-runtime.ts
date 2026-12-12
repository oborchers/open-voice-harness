import { toolServices } from './tools';
import { ToolDispatcher } from './tool-dispatcher';
import { agentRuntime } from './agents';
import type { AgentPorts } from './agents';
import { builtinPorts } from './builtin';
import { clientDispatcherPorts } from './client-dispatcher';
import { clientToolAllowed } from './client-policy';
import { liveAdapter, voiceRelay } from './voice';
import { profileSecrets } from './secrets';
import type { configuration } from './configuration';
import type { Store, EffectGate, Messages } from '@ovh/core';
import type {
  LiveSocketFactory,
  SearchBackend,
  WebRtcProvider,
  LiveAdapter,
  SessionId,
} from '@ovh/core/contracts';
import type { SecretOptions } from '../platform/secrets';
import { clock } from '../platform/runtime';
export interface RuntimePorts {
  live?: (id: SessionId) => LiveAdapter;
  dispatcherModel?: import('@ovh/core/contracts').ModelProvider;
  liveSockets?: LiveSocketFactory;
  webRtc?: WebRtcProvider;
  searchHttp?: import('../platform/web-search').SearchHttp;
  searchBackends?: ReadonlyMap<string, SearchBackend>;
  agents?: AgentPorts;
  secrets?: Omit<SecretOptions, 'home'>;
}

function agentAdapters(
  services: ReturnType<typeof toolServices>,
  overrides?: AgentPorts,
): AgentPorts {
  return {
    registry: services.tools,
    sources: services.sources,
    ...(services.sources.mcpServers.length ? { mcp: services.mcp } : {}),
    ...overrides,
  };
}

function stopTools(services: ReturnType<typeof toolServices>, gate: EffectGate): void {
  gate.cancel();
  services.runtime.stop();
}

export function prepareVoice(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  store: Store,
  sessionId: import('@ovh/core/contracts').SessionId,
  messageRouting?: Pick<Messages['ports'], 'owner' | 'route'>,
) {
  const services = toolServices(store, sessionId, loaded, ports.searchBackends, ports);
  const gate = services.createGate();
  const tools = services.bind(gate);
  const adapters = agentAdapters(services, ports.agents);
  adapters.builtin ??= builtinPorts(
    services,
    gate,
    { home: loaded.home, ...ports.secrets },
    loaded.config.values.profile.live?.delegation === 'client',
  );
  const agentControl = agentRuntime({
    store,
    sessionId: sessionId,
    config: loaded.config.values,
    cwd: loaded.cwd,
    adapters,
    beforePermission: services.beforePermission,
    ...(messageRouting ? { messageRouting } : {}),
  });
  const live =
    ports.live?.(sessionId) ??
    liveAdapter(
      loaded.config.values,
      ports.liveSockets,
      ports.webRtc,
      profileSecrets(loaded.config.values.profile, { home: loaded.home, ...ports.secrets }).key,
      clientDispatcherPorts({
        profile: loaded.config.values.profile,
        store,
        sessionId: sessionId,
        secrets: { home: loaded.home, ...ports.secrets },
        validate: (name, input) => services.tools.validateArguments(name, input),
        ...(ports.dispatcherModel ? { model: ports.dispatcherModel } : {}),
      }),
    );
  const dispatcher = new ToolDispatcher({
    store,
    sessionId: sessionId,
    live,
    gate,
    now: () => clock.now(),
    stop: () => stopTools(services, gate),
    ...(loaded.config.values.profile.live?.delegation === 'client'
      ? {
          allowed: (name: string, input: import('@ovh/core/contracts').JsonValue) =>
            clientToolAllowed(loaded.config.values.profile, name, input),
        }
      : {}),
  });
  const makeAudio = () =>
    voiceRelay(store, sessionId, loaded.config.values, live, {
      ...services.voiceTools,
      key: profileSecrets(loaded.config.values.profile, { home: loaded.home, ...ports.secrets })
        .key,
      attention: agentControl.attention,
      endSession: () => agentControl.inputs.endSession(),
    });
  return ownedVoice({ live, services, tools, agentControl, dispatcher, gate }, makeAudio);
}
function ownedVoice<
  T extends {
    live: LiveAdapter;
    services: { mcp: { close(): void } };
    tools: { close(): void };
    agentControl: ReturnType<typeof agentRuntime>;
    dispatcher: ToolDispatcher;
  },
>(resources: T, makeAudio: () => ReturnType<typeof voiceRelay>) {
  let audio = makeAudio();
  return {
    ...resources,
    get audio() {
      return audio;
    },
    activate() {
      audio = makeAudio();
    },
    close(deleted = false) {
      audio.close();
      resources.dispatcher.close();
      resources.live.close();
      resources.agentControl.close(deleted);
      resources.tools.close();
      resources.services.mcp.close();
    },
  };
}
