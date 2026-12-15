import { configuredTitles } from './title-model';
import { liveSelectionChanges } from './live-selection-changes';
import { approvalSettings, auditConfig, auditedSettings } from './config-audit';
import { version } from '../version';
import { rememberDiagnosticSecret } from '../platform/diagnostic-secrets';
import { browserEffectiveConfig } from './browser-effective-config';
import { publicConfig } from './public-config';
import { liveRegistry } from './live-registry';
import { configuredLiveSettings, type liveSettings } from './live-settings';
import { agentAdmission } from './agent-admission';
import { agentJobs } from './agent-jobs';
import type { AgentJobs } from '../ingress/mcp-jobs';
import { InputError } from '@ovh/core/contracts';
import { messageRouting } from './message-routing';
import { AttachmentFiles } from '../platform/attachments';
import type { BrowserAuth } from '../ingress/browser-auth';
import { bindVoicePorts, prepareVoice } from './conversation-runtime';
import type { RuntimePorts, VoiceRuntimePorts } from './conversation-runtime';
import { conversationRuntimes } from './conversation-runtimes';
import { serverLock } from '../platform/server-lock';
import { assertWebBuild } from '../platform/web-build';
import { Store, Tokens, BrowserSessions } from '@ovh/core';
import { browserPages } from './secret-settings';
import { digest, environment, globalFolder, identity } from '../platform/runtime';
import {
  audioAccess,
  closeRuntime,
  publishListener,
  runtimeListeners,
  startListeners,
} from './listeners';
import type { ApiOptions } from '../ingress/api';
import { handleMcp, MessageMcp } from '../ingress/mcp';
import { mcpTransport } from '../platform/mcp-transport';
import { type RequestIdentity } from '../ingress/credentials';
import { remoteOAuth } from './oauth';
import { discardHearingCapture, startHearingCapture } from '../platform/hearing-capture';
import { bindPolicy, isLoopback } from '../ingress/security';
import { configuration } from './configuration';
import type { LaunchOptions } from './configuration';
import { browserLogin } from './browser';
import { configuredEarcons } from '../platform/earcon-assets';
import { scheduler } from '../platform/provider';
import { eventRetention } from './retention';
import { setupControl } from './setup';
import { runtimeCapabilities } from './capabilities';
import { activeRuntime, runtimeRelay } from './active-runtime';
import { openState } from './tokens';
import { declaredHttpTools } from './http';
export { createToken, listTokens, revokeToken, rotateToken } from './tokens';
import { setupApi } from './setup-api';
import { mcpSettings } from './mcp-settings';
import { releaseSettings } from '../platform/release-settings';

interface BrowserResources {
  browserAuth: BrowserAuth | undefined;
  attachments: AttachmentFiles;
  earcons: ReturnType<typeof configuredEarcons>;
  settings: ReturnType<typeof liveSettings>;
}

export { trust, configuration } from './configuration';
export type { LaunchOptions } from './configuration';

export function start(options: LaunchOptions, ports: RuntimePorts = {}) {
  assertWebBuild();
  const lock = serverLock(options.home ?? globalFolder());
  try {
    discardHearingCapture(lock.home);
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
  for (const warning of loaded.warnings) console.warn(warning);
  const seconds = localHearingSeconds(loaded.config.values.server, options.hearingCaptureSeconds);
  const registry = liveRegistry(ports.liveDefinitions);
  const state = runtimeState(loaded, options.fresh);
  const { store, browserSessions, retention } = state;
  store.usage.restart();
  const browserAuth = browserLogin(loaded.config.values)(browserSessions);
  const origins = new Set<string>();
  const resources = [retention, browserAuth, registry, store];
  const hearingCapture = optionalHearingCapture(loaded.home, seconds);
  const preferredAgent: NonNullable<RuntimePorts['preferredAgent']> = { name: null };
  const voicePorts = { ...ports, hearingCapture, preferredAgent };
  const prepare = activation({
    loaded,
    ports,
    voicePorts,
    state,
    base: () => access.initialApi,
    registry,
    browserAuth,
  });
  const holder = activeRuntime(loaded, { load: () => configuration(options), prepare });
  const access = serverApi(
    options,
    voicePorts,
    { loaded, state, registry, browserAuth, origins },
    holder,
  );
  const { apiOptions, initialApi } = access;
  const lifecycle = installRemoteOAuth(initialApi, state.db, [...resources, hearingCapture]);
  lifecycle.unshift({
    close: () => {
      access.close();
      holder.active()?.close();
    },
  });
  try {
    holder.prepare(loaded)();
  } catch (error) {
    for (const resource of lifecycle) resource?.close();
    throw error;
  }
  const listener = startListeners(
    loaded.config,
    apiOptions,
    lock,
    {
      relay: runtimeRelay(() => holder.active()?.runtimes),
      ...audioAccess(apiOptions, hearingCapture !== undefined, browserAuth),
    },
    lifecycle,
  );
  access.listening(listener.apiUrl ?? listener.url);
  const currentSession = () => apiOptions().conversations?.current() ?? state.session.id;
  const close = closeRuntime(lifecycle, listener, lock, () => {
    store.recordEvent(currentSession(), 'server.stopped', {});
  });
  publishListener(lock, listener, close);
  store.recordEvent(currentSession(), 'server.started', {
    version,
    profile: loaded.config.values.default_profile,
  });
  retention.start();
  return runtimeView({ active: holder.active, listener, store, apiOptions, close });
}

function serverApi(
  options: LaunchOptions,
  ports: RuntimePorts & { preferredAgent: NonNullable<RuntimePorts['preferredAgent']> },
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
  const capabilities = runtimeCapabilities(holder, {
    launch: options,
    registry,
    tokens: state.tokens,
    mcpUrl: () => new URL('/mcp', listenerUrl).href,
    audit: (before, after) =>
      auditConfig(store, apiOptions().conversations?.current() ?? state.session.id, before, after),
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
        auditConfig(
          store,
          apiOptions().conversations?.current() ?? state.session.id,
          before,
          target.config.values,
        );
      };
    },
    open: () => !closed,
  });
  const apiOptions = (): ApiOptions => holder.active()?.apiOptions ?? initialApi;
  const mcp = mcpSettings(holder.current, browserAuth, () => holder.active()?.runtimes);
  const updates = releaseSettings(loaded.home, version, ports.releaseFetch);
  const initialApi = setupApi(loaded, state, { registry, origins, browserAuth, setup }, ports);
  initialApi.searchYield = () =>
    new Promise<void>((resume) => (ports.liveScheduler ?? scheduler).after(0, resume));
  initialApi.capabilities = capabilities;
  initialApi.mcpSettings = mcp.route;
  initialApi.updateSettings = updates;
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

/** Validates a configuration now and builds its runtime when called. */
function activation(parts: {
  loaded: ReturnType<typeof configuration>;
  ports: RuntimePorts;
  voicePorts: RuntimePorts;
  state: ReturnType<typeof runtimeState>;
  base: () => ApiOptions;
  registry: ReturnType<typeof liveRegistry>;
  browserAuth: BrowserResources['browserAuth'];
}) {
  const { loaded, registry, state, voicePorts, browserAuth } = parts;
  return (target: ReturnType<typeof configuration>) => {
    const { earcons, settings, configured } = prepareConfiguration(
      target,
      target === loaded ? undefined : loaded,
      registry,
      parts.ports,
    );
    if (!configured) return;
    return (selected: import('@ovh/core/contracts').SessionId | undefined) =>
      activateRuntime(
        target,
        voicePorts,
        // A reload keeps the conversation the user has selected.
        selected ? { ...state, session: state.store.session(selected) } : state,
        // The startup conversation may be deleted by the time of a reload.
        { ...parts.base(), ...(selected ? { sessionId: selected } : {}) },
        { registry, earcons, settings, browserAuth },
      );
  };
}

function optionalHearingCapture(home: string, seconds: number | undefined) {
  return seconds === undefined ? undefined : startHearingCapture(home, seconds);
}

function localHearingSeconds(
  server: ApiOptions['config']['values']['server'],
  seconds: number | undefined,
): number | undefined {
  if (seconds === undefined) return;
  if (!isLoopback(server.host) || server.public_url)
    throw new Error('Hearing capture requires a loopback listener without a public URL');
  if (!Number.isSafeInteger(seconds) || seconds < 0)
    throw new Error('Hearing capture duration must be a nonnegative integer');
  return seconds;
}

function prepareConfiguration(
  target: ReturnType<typeof configuration>,
  loaded: ReturnType<typeof configuration> | undefined,
  registry: ReturnType<typeof liveRegistry>,
  ports: RuntimePorts,
) {
  if (loaded) inheritListener(target.config, loaded.config);
  registry.validateProfiles(target.config.values.profile);
  // A broken tool file must fail here, while the running runtime is still open.
  declaredHttpTools(target);
  const earcons = configuredEarcons(target);
  const settings = configuredLiveSettings(target, registry, ports, earcons.paths);
  const configured = target.config.values.profile.live.adapter !== undefined;
  if (configured) registry.resolveLive(target.config.values.profile);
  return { earcons, settings, configured };
}

function inheritListener(target: ApiOptions['config'], source: ApiOptions['config']): void {
  target.values.server = { ...source.values.server };
  for (const [field, origin] of Object.entries(source.origins))
    if (field.startsWith('server.')) target.origins[field] = origin;
}

function activateRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  state: ReturnType<typeof runtimeState>,
  base: ApiOptions,
  context: Omit<BrowserResources, 'attachments'> & { registry: ReturnType<typeof liveRegistry> },
) {
  const admission = agentAdmission(state.store, loaded.config.values.profile);
  const cleanup: Array<() => void> = [() => admission.close()];
  try {
    return assembleRuntime(loaded, ports, state, base, { ...context, admission, cleanup });
  } catch (error) {
    for (const close of cleanup) close();
    throw error;
  }
}

function assembleRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  state: ReturnType<typeof runtimeState>,
  base: ApiOptions,
  context: Omit<BrowserResources, 'attachments'> & {
    registry: ReturnType<typeof liveRegistry>;
    admission: ReturnType<typeof agentAdmission>;
    cleanup: Array<() => void>;
  },
) {
  const { store, session } = state;
  const { browserAuth, earcons, settings, registry, admission, cleanup } = context;
  const voicePorts = bindVoicePorts(ports, registry, admission, loaded);
  const attachments = attachmentFiles(loaded);
  const runtimes = conversationRuntimes({
    store,
    folder: loaded.cwd,
    initial: session.id,
    create: (id) =>
      createOwnedRuntime(
        loaded,
        { ...voicePorts, earconAssets: () => settings.earcons.get().previews },
        store,
        id,
        {
          attachments,
          routing: {
            voiceTarget: (...args) => routing.voiceTarget(...args),
            readVoiceStatus: (id) => routing.readVoiceStatus(id),
            owner: (ownerId) => routing.owner(ownerId),
            route: (...args) => routing.route(...args),
            status: (taskId, principal) => routing.status(taskId, principal),
          },
          jobs: {
            external: (taskId) => jobs.external(taskId),
            submit: (...args) => jobs.submit(...args),
            read: (...args) => jobs.read(...args),
            snapshot: (...args) => jobs.snapshot(...args),
            cancel: (...args) => jobs.cancel(...args),
          },
        },
      ),
  });
  cleanup.unshift(() => runtimes.close());
  const routing: ReturnType<typeof messageRouting> = messageRouting({
    store,
    folder: loaded.cwd,
    current: runtimes.id,
    load: runtimes.load,
    readVoiceStatus: (id) => runtimes.peek(id)?.audio.voiceStatus,
    use: runtimes.use,
  });
  const jobs = agentJobs({
    store,
    folder: loaded.cwd,
    profile: loaded.config.values.profile,
    current: runtimes.id,
    use: runtimes.use,
  });
  for (const id of store.remoteMcp.owners(loaded.cwd)) runtimes.load(id);
  const access = { browserAuth, attachments, earcons, settings };
  const stopTitles = configuredTitles(loaded, ports, store);
  cleanup.unshift(stopTitles);
  const apiOptions = runtimeApi(loaded, voicePorts, runtimes, { base, jobs }, access);
  return {
    apiOptions,
    runtimes,
    close() {
      stopTitles();
      admission.close();
      runtimes.close();
    },
  };
}

function createOwnedRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  id: import('@ovh/core/contracts').SessionId,
  context: {
    attachments: AttachmentFiles;
    routing: ReturnType<typeof messageRouting>;
    jobs: AgentJobs;
  },
) {
  const { attachments, routing, jobs } = context;
  const voice = prepareVoice(loaded, ports, store, id, {
    files: attachments,
    messageRouting: routing,
  });
  try {
    const mcp = new MessageMcp(
      voice.agentControl.messages,
      mcpTransport,
      routing.status,
      voice.services.httpBridge(voice.gate),
      jobs,
    );
    return {
      ...voice,
      get audio() {
        return voice.audio;
      },
      mcp,
      close(deleted = false) {
        mcp.close();
        voice.close(deleted);
      },
    };
  } catch (error) {
    voice.close();
    throw error;
  }
}

function runtimeApi(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  runtimes: ReturnType<typeof conversationRuntimes<ReturnType<typeof createOwnedRuntime>>>,
  { base, jobs }: { base: ApiOptions; jobs: AgentJobs },
  access: BrowserResources,
) {
  const { store, origins } = base;
  const { browserAuth, attachments } = access;
  const recordSession = (id: string) => owningSession(store, loaded.cwd, id) ?? runtimes.id();
  const browser = {
    origins,
    store,
    get sessionId() {
      return runtimes.id();
    },
    browserAuth,
    ports,
  };
  return {
    ...base,
    setupOnly: false,
    endCall: (owner?: string) => runtimes.current().audio.endByOperator(owner),
    displayedCall: runtimes.displayedCall,
    mcp: (request: Request, identity: RequestIdentity) =>
      runtimes.use(runtimes.id(), (runtime) => handleMcp(runtime.mcp, request, identity)),
    conversations: {
      current: runtimes.id,
      select: runtimes.select,
      prepareDelete: runtimes.prepareDelete,
      remove: (id: import('@ovh/core/contracts').SessionId) => {
        runtimes.remove(id);
        attachments.remove(id);
      },
    },
    conversationInputs: {
      attachments,
      digest,
      cancel: (
        id: import('@ovh/core/contracts').SessionId,
        message: import('@ovh/core/contracts').TypedMessageId,
      ) => runtimes.load(id).typed.cancel(message),
      submit: (
        id: import('@ovh/core/contracts').SessionId,
        input: import('@ovh/core/contracts').TypedMessageInput,
        principal: string,
        key: string,
      ) => runtimes.load(id).typed.submit(input, principal, key),
    },
    jobs,
    config: loaded.config,
    publicConfig: () => publicConfig(loaded.config, ports.liveRegistry),
    browserEffectiveConfig: () =>
      browserEffectiveConfig(loaded, ports.liveRegistry, access.settings.earcons.get()),
    sourceSettings: runtimes.current,
    resolveLive: () => ports.liveRegistry.resolveLive(loaded.config.values.profile).resolved,
    ...auditedSettings(access.settings, loaded.config, store, runtimes.id, {
      selection: liveSelectionChanges(ports.liveRegistry, runtimes.peek, identity),
      typedInput: (id) => runtimes.peek(id)?.typedInput(),
      agents: (id) => runtimes.peek(id)?.agentControl.agents.executionChoices(),
      callReasoning: (id) => runtimes.peek(id)?.callReasoning(),
    }),
    approvals: approvalSettings(store, loaded, runtimes.id),
    ...browserPages(loaded, ports.secrets, {
      ...browser,
      registry: ports.liveRegistry,
      customAssets: access.earcons.asset,
    }),
    agentEvents: (event: import('@ovh/core/contracts').AgentEvent, sender: string) =>
      runtimes.load(recordSession(event.taskId)).agentControl.event(event, sender),
    requestAnswer: (answer: import('@ovh/core/contracts').RequestAnswer) =>
      runtimes.use(recordSession(answer.requestId), (runtime) =>
        runtime.agentControl.inputs.answer(answer),
      ),
    get messages() {
      return runtimes.current().agentControl.messages;
    },
  };
}

function owningSession(store: Store, folder: string, id: string) {
  const record = store.record(id);
  if (record && store.session(record.sessionId).folder !== folder)
    throw new InputError('Record not found');
  return record?.sessionId;
}

function runtimeState(loaded: ReturnType<typeof configuration>, fresh?: boolean) {
  const { db, store } = openState(loaded.statePath);
  const tokens = new Tokens(db, digest, identity);
  const auth = loaded.config.values.auth;
  const token = auth?.token_env ? environment(auth.token_env) : undefined;
  if (auth?.token_env && !token) {
    store.close();
    throw new Error('Configured token environment variable is missing');
  }
  try {
    rememberDiagnosticSecret(token);
    tokens.configure(token);
  } catch (error) {
    store.close();
    throw error;
  }
  for (const recovered of store.typed.recover())
    store.recordEvent(recovered.session, 'conversation.message', recovered.message);
  const session = store.resume(loaded.cwd, fresh);
  store.voice.recover(session.id);
  const retention = eventRetention(store, scheduler);
  return {
    db,
    store,
    tokens,
    session,
    retention,
    browserSessions: new BrowserSessions(db, digest),
  };
}

function secureConfiguration(options: LaunchOptions) {
  assertWebBuild();
  const loaded = configuration(options);
  bindPolicy(loaded.config.values);
  return loaded;
}

function runtimeView(options: {
  active: () => ReturnType<typeof activateRuntime> | undefined;
  listener: ReturnType<typeof runtimeListeners>;
  store: Store;
  apiOptions: () => ApiOptions;
  close: () => void;
}) {
  const { active, listener, store, apiOptions, close } = options;
  const runtime = () => {
    const current = active();
    if (!current) throw new InputError('Live setup required');
    return current;
  };
  const current = () => runtime().runtimes.current();
  return {
    url: listener.url,
    apiUrl: listener.apiUrl,
    setupIssue: () => apiOptions().setup?.issue(),
    store,
    get live() {
      return current().liveProvider();
    },
    get tools() {
      return current().tools;
    },
    get sources() {
      return current().services.ruleState.sources();
    },
    get mcp() {
      return current().services.mcp;
    },
    get config() {
      return apiOptions().config;
    },
    get agents() {
      return current().agentControl.agents;
    },
    get inputs() {
      return current().agentControl.inputs;
    },
    get attention() {
      return current().agentControl.attention;
    },
    get messages() {
      return current().agentControl.messages;
    },
    event: (...args: Parameters<ReturnType<typeof runtimeApi>['agentEvents']>) =>
      runtime().apiOptions.agentEvents(...args),
    close,
  };
}

function attachmentFiles(loaded: ReturnType<typeof configuration>) {
  return new AttachmentFiles(
    `${loaded.home}/state/attachments`,
    loaded.config.values.profile.attachments!,
  );
}

function installRemoteOAuth(
  options: ApiOptions,
  db: Parameters<typeof remoteOAuth>[2],
  resources: ({ close(): void } | undefined)[],
) {
  try {
    const oauth = remoteOAuth(options.config.values, options.browserAuth, db);
    if (oauth) options.remoteOAuth = oauth;
    return [oauth, ...resources];
  } catch (error) {
    for (const resource of resources) resource?.close();
    throw error;
  }
}
