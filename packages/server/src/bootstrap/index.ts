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
import { globalFolder } from '../platform/runtime';
import { assertWebBuild } from '../platform/web-build';
import { Store, Tokens, BrowserSessions } from '@ovh/core';
import { browserPages } from './secret-settings';
import { openDatabase } from '../platform/database';
import { clock, digest, environment, identity, newToken } from '../platform/runtime';
import { audioAccess, runtimeListeners } from './listeners';
import type { ApiOptions } from '../ingress/api';
import { MessageMcp } from '../ingress/mcp';
import { mcpTransport } from '../platform/mcp-transport';
import {
  backendSender,
  jobCredential,
  principal,
  type RequestIdentity,
} from '../ingress/credentials';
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
import { setupApi } from './setup-api';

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
  const seconds = options.hearingCaptureSeconds;
  if (seconds !== undefined) requireLocalHearingCapture(loaded.config.values.server, seconds);
  const registry = liveRegistry(ports.liveDefinitions);
  const state = runtimeState(loaded, options.fresh);
  const { store, browserSessions, retention } = state;
  const browserAuth = browserLogin(loaded.config.values)(browserSessions);
  const origins = new Set<string>();
  const resources = [retention, browserAuth, registry, store];
  const hearingCapture =
    seconds === undefined ? undefined : startHearingCapture(loaded.home, seconds);
  const voicePorts = { ...ports, hearingCapture };
  let active: ReturnType<typeof activateRuntime> | undefined;
  let closed = false;
  const setup = setupControl({
    launch: options,
    home: loaded.home,
    registry,
    ports,
    profile: () => (active?.apiOptions ?? initialApi).config.values.profile,
    prepare: prepareActivation,
    open: () => !closed,
  });
  const initialApi = setupApi(
    loaded,
    state,
    { registry, origins, browserAuth, setup },
    ports.secrets,
  );
  const lifecycle = installRemoteOAuth(initialApi, state.db, [...resources, hearingCapture]);
  lifecycle.unshift({
    close: () => {
      closed = true;
      active?.close();
    },
  });
  try {
    prepareActivation(loaded)();
  } catch (error) {
    for (const resource of lifecycle) resource?.close();
    throw error;
  }
  const apiOptions = () => active?.apiOptions ?? initialApi;
  const listener = startListeners(
    loaded.config,
    apiOptions,
    lock,
    {
      relay: runtimeRelay(() => active?.runtimes),
      ...audioAccess(apiOptions, hearingCapture !== undefined, browserAuth),
    },
    lifecycle,
  );
  const close = closeRuntime(lifecycle, listener, lock);
  publishListener(lock, listener, close);
  retention.start();
  return runtimeView({ active: () => active, listener, store, apiOptions, close });

  function prepareActivation(target: ReturnType<typeof configuration>) {
    const { earcons, settings, configured } = prepareConfiguration(
      target,
      target === loaded ? undefined : loaded,
      registry,
      ports,
    );
    return () => {
      if (configured)
        active = activateRuntime(target, voicePorts, state, initialApi, {
          registry,
          earcons,
          settings,
          browserAuth,
        });
    };
  }
}

function requireLocalHearingCapture(
  server: ApiOptions['config']['values']['server'],
  seconds: number,
): void {
  if (!isLoopback(server.host) || server.public_url)
    throw new Error('Hearing capture requires a loopback listener without a public URL');
  if (!Number.isSafeInteger(seconds) || seconds < 0)
    throw new Error('Hearing capture duration must be a nonnegative integer');
}

function runtimeRelay(
  runtimes: () => ReturnType<typeof activateRuntime>['runtimes'] | undefined,
): import('@ovh/core/contracts').AudioRelay {
  return {
    attach: (link) => runtimes()?.relay.attach(link),
    receive: (link, data) => runtimes()?.relay.receive(link, data),
    detach: (link) => runtimes()?.relay.detach(link),
    revoke: (link) => runtimes()?.relay.revoke(link),
    close: () => {},
  };
}

function prepareConfiguration(
  target: ReturnType<typeof configuration>,
  loaded: ReturnType<typeof configuration> | undefined,
  registry: ReturnType<typeof liveRegistry>,
  ports: RuntimePorts,
) {
  if (loaded) inheritListener(target.config, loaded.config);
  registry.validateProfiles(target.config.values.profile);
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
  const voicePorts = bindVoicePorts(ports, registry, admission);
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
    use: runtimes.use,
  });
  const jobs = agentJobs({
    store,
    folder: loaded.cwd,
    profile: loaded.config.values.profile,
    current: runtimes.id,
    use: runtimes.use,
  });
  const access = { browserAuth, attachments, earcons, settings };
  const apiOptions = runtimeApi(loaded, voicePorts, runtimes, { base, jobs }, access);
  return {
    apiOptions,
    runtimes,
    close() {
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
    const mcp = agentMcp(
      voice.agentControl,
      voice.services.httpBridge(voice.gate),
      routing.status,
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

function handleMcp(mcp: MessageMcp, request: Request, identity: RequestIdentity) {
  return mcp.handle(
    request,
    principal(identity),
    jobCredential(identity),
    identity.sender,
    backendSender(identity),
  );
}

function runtimeApi(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  runtimes: ReturnType<typeof conversationRuntimes<ReturnType<typeof createOwnedRuntime>>>,
  state: { base: ApiOptions; jobs: AgentJobs },
  access: BrowserResources,
) {
  const { base } = state;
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
  };
  return {
    ...base,
    setupOnly: false,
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
    jobs: state.jobs,
    config: loaded.config,
    publicConfig: () => publicConfig(loaded.config, ports.liveRegistry),
    resolveLive: () => ports.liveRegistry.resolveLive(loaded.config.values.profile).resolved,
    liveSettings: access.settings,
    earconSettings: access.settings.earcons,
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

function publishListener(
  lock: ReturnType<typeof serverLock>,
  listener: Pick<ReturnType<typeof runtimeListeners>, 'url' | 'apiUrl'>,
  close: () => void,
): void {
  try {
    lock.publish(listener.url, listener.apiUrl);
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
function openState(path: string) {
  try {
    return openDatabase(path, (db) => ({ db, store: new Store(db, clock, identity) }));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot open runtime state at ${path}: ${reason}`, { cause: error });
  }
}

function withTokens<T>(options: LaunchOptions, run: (tokens: Tokens) => T): T {
  const { db, store } = openState(configuration(options).statePath);
  try {
    return run(new Tokens(db, digest, identity));
  } finally {
    store.close();
  }
}

export function createToken(options: LaunchOptions, sender: string, agentSubmit = false): string {
  const token = newToken();
  withTokens(options, (tokens) => tokens.register(token, sender, agentSubmit));
  return token;
}

export function listTokens(options: LaunchOptions): ReturnType<Tokens['list']> {
  return withTokens(options, (tokens) => tokens.list());
}

export function revokeToken(options: LaunchOptions, id: string): void {
  withTokens(options, (tokens) => tokens.revoke(id));
}

export function rotateToken(options: LaunchOptions, id: string): string {
  const token = newToken();
  withTokens(options, (tokens) => tokens.rotate(id, token));
  return token;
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

function agentMcp(
  control: ReturnType<typeof prepareVoice>['agentControl'],
  http: import('@ovh/core/contracts').HttpMcpBridge,
  status: ReturnType<typeof messageRouting>['status'],
  jobs: AgentJobs,
): MessageMcp {
  return new MessageMcp(control.messages, mcpTransport, status, http, jobs);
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
      return current().services.sources;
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

function startListeners(
  config: Parameters<typeof runtimeListeners>[0],
  options: Parameters<typeof runtimeListeners>[1],
  lock: Parameters<typeof runtimeListeners>[2],
  audio: Parameters<typeof runtimeListeners>[3],
  resources: ({ close(): void } | undefined)[],
) {
  try {
    return runtimeListeners(config, options, lock, audio);
  } catch (error) {
    for (const resource of resources) resource?.close();
    throw error;
  }
}

function approvalSettings(
  store: Store,
  loaded: ReturnType<typeof configuration>,
  current: () => import('@ovh/core/contracts').SessionId,
) {
  return {
    get: () => ({
      mode: store.approvals.get(loaded.cwd, loaded.config.values.profile.approvals?.mode),
    }),
    set: (value: import('@ovh/core/contracts').ApprovalSettings) => {
      store.approvals.set(
        store,
        current(),
        value.mode,
        loaded.config.values.profile.approvals?.mode,
      );
      return { mode: value.mode };
    },
  };
}
