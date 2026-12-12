import { InputError } from '@ovh/core/contracts';
import { messageRouting } from './message-routing';
import { AttachmentFiles } from '../platform/attachments';
import type { BrowserAuth } from '../ingress/browser-auth';
import { prepareVoice } from './conversation-runtime';
import type { RuntimePorts } from './conversation-runtime';
import { conversationRuntimes } from './conversation-runtimes';
import { serverLock } from '../platform/server-lock';
import { globalFolder } from '../platform/runtime';
import { assertWebBuild } from '../platform/web-build';
import { Store, Tokens, BrowserSessions } from '@ovh/core';
import { browserPages } from './secret-settings';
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
import { browserWatch, browserLogin, browserOrigins } from './browser';

export { trust, configuration } from './configuration';
export type { LaunchOptions } from './configuration';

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
  const attachments = attachmentFiles(loaded);
  const runtimes = conversationRuntimes({
    store,
    folder: loaded.cwd,
    initial: session.id,
    create: (id) =>
      createOwnedRuntime(loaded, ports, store, id, {
        attachments,
        routing: {
          owner: (ownerId) => routing.owner(ownerId),
          route: (input, principal, kind) => routing.route(input, principal, kind),
          status: (taskId, principal) => routing.status(taskId, principal),
        },
      }),
  });
  const routing: ReturnType<typeof messageRouting> = messageRouting({
    store,
    folder: loaded.cwd,
    current: runtimes.id,
    load: runtimes.load,
  });
  const { host, port } = loaded.config.values.server;
  const apiOptions = runtimeApi(
    loaded,
    ports,
    runtimes,
    { store, tokens, session },
    { browserAuth, attachments },
  );
  const listener = listen(host, port, lock.handler(api(apiOptions)), {
    relay: runtimes.relay,
    authorize: (request) => rejection(request, apiOptions),
    ...browserWatch(browserAuth, tokens),
  });
  browserOrigins(loaded.config.values, listener.port!).forEach((origin) =>
    apiOptions.origins.add(origin),
  );
  const close = closeRuntime([browserAuth, runtimes, store], listener, lock);
  publishListener(lock, listener.url.toString(), close);
  return {
    url: listener.url.toString(),
    store,
    get live() {
      return runtimes.current().live;
    },
    get tools() {
      return runtimes.current().tools;
    },
    get sources() {
      return runtimes.current().services.sources;
    },
    get mcp() {
      return runtimes.current().services.mcp;
    },
    config: loaded.config,
    get agents() {
      return runtimes.current().agentControl.agents;
    },
    get inputs() {
      return runtimes.current().agentControl.inputs;
    },
    get attention() {
      return runtimes.current().agentControl.attention;
    },
    get messages() {
      return runtimes.current().agentControl.messages;
    },
    event: apiOptions.agentEvents,
    close,
  };
}
function createOwnedRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  store: Store,
  id: import('@ovh/core/contracts').SessionId,
  context: { attachments: AttachmentFiles; routing: ReturnType<typeof messageRouting> },
) {
  const { attachments, routing } = context;
  const voice = prepareVoice(loaded, ports, store, id, {
    files: attachments,
    messageRouting: routing,
  });
  const mcp = agentMcp(voice.agentControl, voice.services.httpBridge(voice.gate), routing.status);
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
}

function runtimeApi(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  runtimes: ReturnType<typeof conversationRuntimes<ReturnType<typeof createOwnedRuntime>>>,
  state: Pick<ReturnType<typeof runtimeState>, 'store' | 'tokens' | 'session'>,
  access: { browserAuth: BrowserAuth | undefined; attachments: AttachmentFiles },
) {
  const { store, tokens, session } = state;
  const { browserAuth, attachments } = access;
  const current = runtimes.current;
  const recordOwner = (id: string) => {
    const record = store.record(id);
    if (!record) return current();
    if (store.snapshot(record.sessionId).session.folder !== loaded.cwd)
      throw new InputError('Record not found');
    return runtimes.load(record.sessionId);
  };
  const origins = new Set<string>();
  const browser = {
    origins,
    store,
    get sessionId() {
      return runtimes.id();
    },
    browserAuth,
  };
  return {
    mcp: (request: Request, sender: string) => current().mcp.handle(request, sender),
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
      submit: (
        id: import('@ovh/core/contracts').SessionId,
        input: import('@ovh/core/contracts').TypedMessageInput,
        principal: string,
        key: string,
      ) => runtimes.load(id).typed.submit(input, principal, key),
    },
    store,
    tokens,
    config: loaded.config,
    sessionId: session.id,
    origins,
    openapi,
    approvals: {
      get: () => ({
        mode: store.approvals.get(loaded.cwd, loaded.config.values.profile.approvals?.mode),
      }),
      set: (value: import('@ovh/core/contracts').ApprovalSettings) => {
        store.approvals.set(
          store,
          runtimes.id(),
          value.mode,
          loaded.config.values.profile.approvals?.mode,
        );
        return { mode: value.mode };
      },
    },
    ...browserPages(loaded, ports.secrets, browser),
    agentEvents: (event: import('@ovh/core/contracts').AgentEvent, sender: string) =>
      recordOwner(event.taskId).agentControl.event(event, sender),
    requestAnswer: (answer: import('@ovh/core/contracts').RequestAnswer) =>
      recordOwner(answer.requestId).agentControl.inputs.answer(answer),
    get messages() {
      return runtimes.current().agentControl.messages;
    },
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
  for (const recovered of store.typed.recover())
    store.recordEvent(recovered.session, 'conversation.message', recovered.message);
  const session = store.resume(loaded.cwd, fresh);
  store.voice.recover(session.id);
  store.prune();
  return { store, tokens, session, browserSessions: new BrowserSessions(db, digest) };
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
): MessageMcp {
  return new MessageMcp(control.messages, mcpTransport, status, http);
}

function attachmentFiles(loaded: ReturnType<typeof configuration>) {
  return new AttachmentFiles(
    `${loaded.home}/state/attachments`,
    loaded.config.values.profile.attachments!,
  );
}
