import { serverLock } from '../platform/server-lock';
import { globalFolder } from '../platform/runtime';
import { assertWebBuild } from '../platform/web-build';
import { Store, Tokens, BrowserSessions } from '@ovh/core';
import type { EffectGate } from '@ovh/core';
import type { LiveSocketFactory, SearchBackend, WebRtcProvider } from '@ovh/core/contracts';
import { profileSecrets } from './secrets';
import { browserPages } from './secret-settings';
import type { SecretOptions } from '../platform/secrets';
import { toolServices } from './tools';
import { ToolDispatcher } from './tool-dispatcher';
import openapi from '../../../../schemas/openapi.json';
import { openDatabase } from '../platform/database';
import { clock, digest, environment, identity, newToken } from '../platform/runtime';
import { listen } from '../platform/listener';
import { api, rejection } from '../ingress/api';
import { MessageMcp } from '../ingress/mcp';
import { mcpTransport } from '../platform/mcp-transport';
import { bindPolicy } from '../ingress/security';
import { configuration } from './configuration';
import type { LaunchOptions } from './configuration';
import { liveAdapter, voiceRelay } from './voice';
import { browserWatch, browserLogin, browserOrigins } from './browser';
import { agentRuntime } from './agents';
import type { AgentPorts } from './agents';
import { builtinPorts } from './builtin';
import { clientDispatcherPorts } from './client-dispatcher';
import { clientToolAllowed } from './client-policy';

export { trust, configuration } from './configuration';
export type { LaunchOptions } from './configuration';
interface RuntimePorts {
  dispatcherModel?: import('@ovh/core/contracts').ModelProvider;
  liveSockets?: LiveSocketFactory;
  webRtc?: WebRtcProvider;
  searchHttp?: import('../platform/web-search').SearchHttp;
  searchBackends?: ReadonlyMap<string, SearchBackend>;
  agents?: AgentPorts;
  secrets?: Omit<SecretOptions, 'home'>;
}
export function start(options: LaunchOptions, ports: RuntimePorts = {}) {
  assertWebBuild();
  const lock = serverLock(options.home ?? globalFolder());
  try {
    return startLocked({ ...options, home: lock.home }, ports, lock);
  } catch (error) {
    lock.release();
    throw error;
  }
}
function startLocked(
  options: LaunchOptions,
  ports: RuntimePorts,
  lock: ReturnType<typeof serverLock>,
) {
  const loaded = secureConfiguration(options);
  const { store, tokens, browserSessions, session } = runtimeState(loaded, options.fresh);
  const browserAuth = browserLogin(loaded.config.values)(browserSessions);
  const { live, services, tools, agentControl, dispatcher, audio, gate } = prepareVoice(
    loaded,
    ports,
    store,
    session.id,
  );

  const { host, port } = loaded.config.values.server;
  const origins = new Set<string>();
  const mcp = agentMcp(agentControl, services.httpBridge(gate));
  const browser = { origins, store, sessionId: session.id, browserAuth };
  const apiOptions = {
    mcp: mcp.handle.bind(mcp),
    store,
    tokens,
    config: loaded.config,
    sessionId: session.id,
    origins,
    openapi,
    ...browserPages(loaded, ports.secrets, browser),
    agentEvents: agentControl.event,
    requestAnswer: agentControl.inputs.answer.bind(agentControl.inputs),
    messages: agentControl.messages,
  };
  const listener = listen(host, port, lock.handler(api(apiOptions)), {
    relay: audio,
    authorize: (request) => rejection(request, apiOptions),
    ...browserWatch(browserAuth, tokens),
  });
  browserOrigins(loaded.config.values, listener.port!).forEach((origin) => origins.add(origin));
  const close = closeRuntime(
    [browserAuth, mcp, dispatcher, audio, live, agentControl, tools, services.mcp, store],
    listener,
    lock,
  );
  publishListener(lock, listener.url.toString(), close);
  return {
    url: listener.url.toString(),
    store,
    live,
    tools,
    sources: services.sources,
    mcp: services.mcp,
    config: loaded.config,
    ...agentControl,
    close,
  };
}
function publishListener(
  lock: ReturnType<typeof serverLock>,
  url: string,
  close: () => void,
): void {
  try {
    lock.publish(url);
  } catch (error) {
    close();
    throw error;
  }
}
function closeRuntime(
  resources: ({ close(): void } | undefined)[],
  listener: { stop(force: boolean): Promise<void> },
  lock: { release(): void },
): () => void {
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    try {
      void listener.stop(true);
      for (const resource of resources) resource?.close();
    } finally {
      lock.release();
    }
  };
}
export function createToken(options: LaunchOptions, sender: string): string {
  const loaded = configuration(options);
  const db = openDatabase(loaded.statePath);
  const store = new Store(db, clock, identity);
  const token = newToken();
  try {
    new Tokens(db, digest).register(token, sender);
    return token;
  } finally {
    store.close();
  }
}

function runtimeState(loaded: ReturnType<typeof configuration>, fresh?: boolean) {
  const db = openDatabase(loaded.statePath);
  const store = new Store(db, clock, identity);
  const tokens = new Tokens(db, digest);
  const auth = loaded.config.values.auth;
  const token = auth?.token_env ? environment(auth.token_env) : undefined;
  if (auth?.token_env && !token) {
    store.close();
    throw new Error('Configured token environment variable is missing');
  }
  if (token) tokens.register(token, 'configured');
  const session = store.resume(loaded.cwd, fresh);
  store.voice.recover(session.id);
  store.prune();
  return { store, tokens, session, browserSessions: new BrowserSessions(db, digest) };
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

function secureConfiguration(options: LaunchOptions) {
  assertWebBuild();
  const loaded = configuration(options);
  bindPolicy(loaded.config.values);
  return loaded;
}

function agentMcp(
  control: ReturnType<typeof agentRuntime>,
  http: import('@ovh/core/contracts').HttpMcpBridge,
): MessageMcp {
  return new MessageMcp(
    control.messages,
    mcpTransport,
    (id, principal) => control.agents.statusFor(id, principal),
    http,
  );
}

function prepareVoice(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  store: Store,
  sessionId: import('@ovh/core/contracts').SessionId,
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
  });
  const live = liveAdapter(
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
  const audio = voiceRelay(store, sessionId, loaded.config.values, live, {
    ...services.voiceTools,
    key: profileSecrets(loaded.config.values.profile, { home: loaded.home, ...ports.secrets }).key,
    attention: agentControl.attention,
    endSession: () => agentControl.inputs.endSession(),
  });
  return { live, services, tools, agentControl, dispatcher, audio, gate };
}
