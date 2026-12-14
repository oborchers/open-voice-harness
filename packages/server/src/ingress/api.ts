import { auditRejection } from './request-audit';
import { runtimeErrorClass } from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import { readJson } from './request-json';
import { conversationInputApi } from './conversation-input-api';
import type { ConversationInputControl } from './conversation-input-api';
import { conversationApi, ConversationBusy } from './conversation-api';
import type { ConversationControl } from './conversation-api';
import type { BrowserAuth } from './browser-auth';
import { agentJobApi } from './agent-job-api';
import type { AgentJobs } from './mcp-jobs';
import { messageApi } from './message-api';
import {
  Conflict,
  VoiceInactive,
  RequestAnswerConflict,
  CursorExpired,
  ConversationMissing,
  ownsResource,
  parseConnection,
  parseAgentEvent,
  parseUserRequestAnswer,
  parseApprovalSettings,
  parseLiveSettingsInput,
  parseEarconSettingsInput,
  parseVoiceStatusInput,
} from '@ovh/core';
import type { Store, Tokens, Messages } from '@ovh/core';
import type {
  EffectiveConfig,
  BrowserEffectiveConfig,
  PublicConfig,
  SessionId,
  AgentEvent,
  RequestAnswer,
  ApprovalSettings,
  ResolvedLive,
} from '@ovh/core/contracts';
import { CallOwnerMismatch } from './audio';
import {
  checkWebBoundary,
  directLoopbackOrigin,
  isLoopback,
  localOperatorRequest,
} from './security';
import {
  allowed,
  listenerRejection,
  oauthRoute,
  operationFor,
  remoteOperation,
  type Operation,
} from './access';
import {
  backendSender,
  credential,
  jobCredential,
  principal,
  validIdentity,
  type RequestIdentity,
  type RemoteOAuth,
} from './credentials';
import type { ListenerAccess } from './access';
import { eventStream } from './events';
import { setupRequired, setupRoute, type SetupControl } from './setup';
import { capabilityRoute, type CapabilityControl } from './capabilities';

export interface ApiOptions {
  access?: ListenerAccess;
  setup?: SetupControl;
  capabilities?: CapabilityControl;
  mcpSettings?: (request: Request, identity: RequestIdentity, peer?: string) => Promise<Response>;
  setupOnly?: boolean;
  store: Store;
  conversations?: ConversationControl;
  conversationInputs?: ConversationInputControl;
  endCall?: (owner?: string) => boolean;
  tokens: Tokens;
  watchToken?: (valid: () => boolean, expired: () => void) => () => void;
  config: EffectiveConfig;
  publicConfig?: () => PublicConfig;
  browserEffectiveConfig?: () => BrowserEffectiveConfig;
  ruleFiles?: () => import('@ovh/core/contracts').RuleFiles;
  resolveLive?(): Pick<ResolvedLive, 'transport'>;
  sessionId: SessionId;
  origins: Set<string>;
  openapi: object;
  messages?: Messages;
  jobs?: AgentJobs;
  mcp?: (request: Request, identity: RequestIdentity) => Promise<Response>;
  remoteOAuth?: RemoteOAuth;
  agentEvents?: (event: AgentEvent, sender: string) => void;
  requestAnswer?: (answer: RequestAnswer) => Promise<RequestAnswer>;
  earconSettings?: {
    get(): import('@ovh/core/contracts').EarconSettings;
    set(
      value: import('@ovh/core/contracts').EarconSettingsInput,
    ): import('@ovh/core/contracts').EarconSettings;
  };
  liveSettings?: {
    get(includeCatalog?: boolean): Promise<import('@ovh/core/contracts').LiveSettings>;
    set(
      value: import('@ovh/core/contracts').LiveSettingsInput,
      includeCatalog?: boolean,
    ): Promise<import('@ovh/core/contracts').LiveSettings>;
  };
  approvals?: { get(): ApprovalSettings; set(value: ApprovalSettings): ApprovalSettings };
  browserAuth?: BrowserAuth;
  settings?: (
    request: Request,
    peer?: string,
    valid?: () => boolean,
  ) => Promise<Response | undefined>;
  assets?: (request: Request) => Promise<Response | undefined>;
}
class ServiceUnavailable extends Error {}
const json = (value: unknown, status = 200) => Response.json(value, { status });
export async function authorizeAudio(
  request: Request,
  options: ApiOptions,
): Promise<RequestIdentity | Response> {
  const boundary = boundaryRejection(request, options);
  if (boundary) return boundary;
  const result = authenticatedOperation(request, options, 'operator');
  if (result instanceof Response) return result;
  return (await liveRejection(options)) ?? result;
}

async function liveRejection(options: ApiOptions): Promise<Response | undefined> {
  const reason = await options.setup?.issue();
  if (reason) return setupRequired(reason);
}

function boundaryRejection(request: Request, options: ApiOptions): Response | undefined {
  const hidden = listenerRejection(request, options.access, Boolean(options.remoteOAuth));
  if (hidden) return hidden;
  if (!checkWebBoundary(request, options.origins))
    return json({ error: 'Foreign Host or Origin' }, 403);
  if (
    options.config.values.auth.mode === 'none' &&
    ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((name) =>
      request.headers.has(name),
    )
  )
    return json({ error: 'Unauthenticated proxy requests are forbidden' }, 403);
}
function authenticate(
  request: Request,
  options: ApiOptions,
  operation: Operation,
): RequestIdentity | Response {
  const bearer = request.headers.has('authorization');
  if (bearer) {
    const access = credential(request, operation, options);
    if (access) return access;
  }
  const auth = options.browserAuth;
  const remote =
    options.access === 'browser' && options.remoteOAuth && remoteOperation(operation)
      ? options.remoteOAuth
      : undefined;
  if (remote && (bearer || !auth?.authenticatedSession(request))) {
    return Response.json(
      { error: 'OAuth access token required' },
      {
        status: 401,
        headers: { 'WWW-Authenticate': remote.challenge(bearer), 'Cache-Control': 'no-store' },
      },
    );
  }
  if (bearer) return json({ error: 'Invalid bearer token' }, 401);
  if (auth && options.access !== 'api') return browserIdentity(auth, request);
  if (options.config.values.auth.mode === 'none' && isLoopback(options.config.values.server.host))
    return { kind: 'local', sender: 'local' };
  return json({ error: 'Bearer token required' }, 401);
}

function browserIdentity(auth: BrowserAuth, request: Request): RequestIdentity | Response {
  const session = auth.authenticate(request);
  if (session instanceof Response) return session;
  return {
    kind: 'operator',
    sender: `${session.claim}:${session.value}`,
    valid: () => Boolean(auth.authenticatedSession(request)),
    watch: (expired) => auth.watch(request, expired),
  };
}

function authenticatedOperation(request: Request, options: ApiOptions, operation: Operation) {
  const identity = authenticate(request, options, operation);
  if (identity instanceof Response) return identity;
  if (!allowed(identity.kind, operation, options.access))
    return json({ error: 'Operation forbidden' }, 403);
  return identity;
}

function cursor(request: Request, url: URL, watermark: number): number {
  const raw =
    request.headers.get('last-event-id') ?? url.searchParams.get('after') ?? String(watermark);
  if (!/^\d+$/.test(raw)) throw new InputError('Invalid event cursor');
  return Number(raw);
}
export function api(options: ApiOptions): (request: Request, peer?: string) => Promise<Response> {
  const state = apiState(options);
  const inputs = options.conversationInputs
    ? conversationInputApi(options.store, state.folder, options.conversationInputs)
    : undefined;
  const conversations = async (request: Request, identity: RequestIdentity) =>
    (await inputs?.(request, {
      principal: identity.sender,
      valid: () => validIdentity(identity),
    })) ?? state.conversations(request, identity.sender);
  async function route(request: Request, identity: RequestIdentity): Promise<Response> {
    const conversation = await conversations(request, identity);
    if (conversation) return conversation;
    const session = state.current();
    const folder = state.folder;
    const url = new URL(request.url);
    const key = request.headers.get('idempotency-key') ?? '';
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /v1/openapi.json':
        return json(options.openapi);
      case 'GET /v1/config/effective':
        if (!options.publicConfig)
          throw new ServiceUnavailable('Effective configuration unavailable');
        return json(options.publicConfig());
      case 'GET /v1/session':
        return json(options.store.snapshot(state.read(identity), true));
      case 'GET /v1/voice/status':
        return voiceStatus(url, options.messages, identity);
      case 'POST /v1/session/connections': {
        const input = parseConnection(await readJson(request));
        if (!validIdentity(identity)) return revoked();
        return json(
          options.store.mutate(
            `${principal(identity)}:${url.pathname}:${folder}`,
            key,
            JSON.stringify(input),
            () => options.store.connect(session, input.kind),
          ),
        );
      }
      case 'POST /v1/agents/events':
        return acceptAgentEvent(request, options, identity, folder);
      case 'POST /v1/requests/answer':
        return answerRequest(request, options, identity);
      case 'GET /v1/events':
        return readEvents(request, url, options, identity, state.current);
      default:
        return (await options.assets?.(request)) ?? json({ error: 'Route not found' }, 404);
    }
  }
  const handle = apiHandler(options, route);
  return async (request, peer) => {
    const response = await handle(request, peer);
    try {
      await auditRejection(request, response, options);
    } catch (error) {
      options.store.runtimeFailure(options.sessionId, {
        category: 'internal',
        location: 'api.audit',
        errorClass: runtimeErrorClass(error),
      });
    }
    if (new URL(request.url).pathname === '/v1/setup')
      response.headers.set('Cache-Control', 'no-store');
    return response;
  };
}
function apiState(options: ApiOptions) {
  let session = options.sessionId;
  const folder = options.store.session(session).folder;
  const current = () => options.conversations?.current() ?? session;
  const control = options.conversations ?? {
    current,
    select: (id: SessionId) => {
      session = id;
      options.store.conversations.select(folder, id);
    },
    remove: () => {},
  };

  return {
    current,
    folder,
    read: (identity: RequestIdentity) =>
      identity.kind === 'operator' && !options.conversations ? options.sessionId : current(),
    conversations: conversationApi({
      store: options.store,
      folder,
      control,
      transport: () => {
        if (!options.resolveLive) throw new ServiceUnavailable('Live setup required');
        return options.resolveLive().transport;
      },
      attachments: options.conversationInputs?.attachments.policy,
    }),
  };
}

function readEvents(
  request: Request,
  url: URL,
  options: ApiOptions,
  identity: RequestIdentity,
  current: () => SessionId,
): Response {
  const store = options.store;
  const folder = store.session(options.sessionId).folder;
  const own =
    identity.kind === 'local-token'
      ? { owner: identity.owner, principal: principal(identity) }
      : undefined;
  return eventStream(store, cursor(request, url, store.watermark()), request.signal, {
    limit: options.config.values.profile.event_replay_limit ?? 10000,
    scope: { folder, ...(own ? { own } : {}) },
    ...(identity.kind === 'operator'
      ? { currentSession: options.conversations ? current : () => options.sessionId }
      : {}),
    ...(identity.kind !== 'local' ? { valid: identity.valid, watch: identity.watch } : {}),
  });
}

function apiHandler(
  options: ApiOptions,
  route: (request: Request, identity: RequestIdentity) => Promise<Response>,
) {
  return async (request: Request, peer?: string) => {
    try {
      const boundary = boundaryRejection(request, options);
      if (boundary) return boundary;
      const operation = operationFor(request)!;
      if (!request.headers.has('authorization') && (operation === 'login' || operation === 'oauth'))
        return await publicRoute(request, operation, options);
      const identity = authenticatedOperation(request, options, operation);
      if (identity instanceof Response) return identity;
      if (operation === 'mcp-settings' && options.mcpSettings) {
        const response = await options.mcpSettings(request, identity, peer);
        return validIdentity(identity) ? response : revoked();
      }
      if (operation === 'setup-read' || operation === 'setup-write')
        return await authorizedSetup(request, options, identity, operation, peer);
      return await protectedRoute(request, options, identity, operation, { route, peer });
    } catch (error) {
      return apiError(error, options);
    }
  };
}

async function authorizedSetup(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  operation: Operation,
  peer: string | undefined,
) {
  if (!options.setup) return json({ error: 'Route not found' }, 404);
  const local = localOperatorRequest(request, options.config.values.server, peer, identity.kind);
  if (operation === 'setup-write' && !local) return json({ error: 'Local operator required' }, 403);
  const response = await setupRoute(request, options.setup, local);
  return validIdentity(identity) ? response : revoked();
}

async function publicRoute(request: Request, operation: Operation, options: ApiOptions) {
  return (
    (await (oauthRoute(request, operation)
      ? options.remoteOAuth?.route(request)
      : options.browserAuth?.route(request))) ?? json({ error: 'Route not found' }, 404)
  );
}

function effectiveConfigRoute(request: Request, options: ApiOptions): Response | undefined {
  const path = new URL(request.url).pathname;
  const read =
    path === '/v1/settings/effective' ? options.browserEffectiveConfig : options.ruleFiles;
  if (path !== '/v1/settings/effective' && path !== '/v1/settings/rule-files') return;
  if (!read) throw new ServiceUnavailable('Settings unavailable');
  return Response.json(read(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}

async function protectedRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  operation: Operation,
  handlers: { route: Parameters<typeof apiHandler>[1]; peer: string | undefined },
) {
  if (['login', 'oauth', 'account', 'consent'].includes(operation))
    return await publicRoute(request, operation, options);
  if (operation === 'call-end') return callEnd(request, options, identity, handlers.peer);
  const rejected = await runtimeRejection(request, options, operation);
  if (rejected) return rejected;
  const response =
    (await (operation === 'secrets'
      ? options.settings?.(request, handlers.peer, () => validIdentity(identity))
      : undefined)) ??
    effectiveConfigRoute(request, options) ??
    (await earconSettingsRoute(request, options, identity)) ??
    (await liveSettingsRoute(request, options, identity)) ??
    (await approvalSettingsRoute(request, options, identity)) ??
    (await unlockRoute(request, options, identity, handlers.peer)) ??
    (await jobsRoute(request, options, identity)) ??
    (await messagesRoute(request, options, identity)) ??
    (await handlers.route(request, identity));
  if (validIdentity(identity)) return response;
  void response.body?.cancel().catch(() => {});
  return revoked();
}

function callEnd(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  peer: string | undefined,
): Response {
  if (!validIdentity(identity)) return revoked();
  const server = options.config.values.server;
  const listener =
    options.access === 'api' ? { host: '127.0.0.1', port: server.api_port ?? 0 } : server;
  if (identity.kind !== 'operator' && !directLoopbackOrigin(request, listener, peer))
    return json({ error: 'Local call control requires a direct loopback connection' }, 403);
  try {
    const result: import('@ovh/core/contracts').CallEnd = {
      ended: options.endCall?.(identity.kind === 'operator' ? identity.sender : undefined) ?? false,
    };
    return json(result);
  } catch (error) {
    if (error instanceof CallOwnerMismatch) return json({ error: 'Call owner required' }, 403);
    throw error;
  }
}

async function runtimeRejection(request: Request, options: ApiOptions, operation: Operation) {
  const path = new URL(request.url).pathname;
  if (
    options.setupOnly &&
    operation !== 'assets' &&
    operation !== 'secrets' &&
    path !== '/v1/openapi.json'
  )
    return setupRequired();
  if (
    operation === 'local-operator' ||
    operation === 'mcp' ||
    path === '/v1/audio' ||
    (request.method === 'POST' &&
      /^\/v1\/conversations(?:\/[^/]+\/(?:resume|messages))?$/.test(path))
  )
    return liveRejection(options);
}

function revoked(): Response {
  return json({ error: 'Credential expired or revoked' }, 401);
}

async function acceptAgentEvent(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  folder: string,
): Promise<Response> {
  if (!options.agentEvents) throw new ServiceUnavailable('Agent ingress unavailable');
  const event = parseAgentEvent(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  const task = options.store.record(event.taskId);
  if (
    !task ||
    !('conversationId' in task) ||
    !ownsResource(backendSender(identity), task.data['principal']) ||
    options.store.session(task.sessionId).folder !== folder
  )
    return json({ error: 'Task not found' }, 404);
  return json(
    options.store.mutate(
      `${principal(identity)}:agent-event:${event.taskId}`,
      request.headers.get('idempotency-key') ?? '',
      JSON.stringify(event),
      () => {
        options.agentEvents!(event, identity.sender);
        return { accepted: true };
      },
    ),
  );
}

function apiError(error: unknown, options: ApiOptions): Response {
  if (error instanceof VoiceInactive) return json(error.result(), 409);
  if (error instanceof ConversationBusy)
    return json({ error: error.message, tasks: error.tasks }, 409);
  if (error instanceof RequestAnswerConflict)
    return json({ error: `Bereits beantwortet: ${error.choice}` }, 409);
  const status =
    error instanceof Conflict
      ? 409
      : error instanceof CursorExpired
        ? 410
        : error instanceof ConversationMissing
          ? 404
          : error instanceof ServiceUnavailable
            ? 503
            : error instanceof InputError
              ? 400
              : 500;
  if (status === 500) {
    options.store.runtimeFailure(options.conversations?.current() ?? options.sessionId, {
      category: 'internal',
      location: 'api.request',
      errorClass: runtimeErrorClass(error),
    });
    return json({ error: 'Internal server error' }, status);
  }
  return json({ error: (error as Error).message }, status);
}

function voiceStatus(
  url: URL,
  messages: Messages | undefined,
  identity: RequestIdentity,
): Response {
  if (!messages) throw new ServiceUnavailable('Back-channel unavailable');
  const input = parseVoiceStatusInput(Object.fromEntries(url.searchParams));
  return Response.json(messages.voiceStatus(input, principal(identity), backendSender(identity)), {
    headers: { 'Cache-Control': 'no-store' },
  });
}

async function messagesRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  if (new URL(request.url).pathname === '/mcp' && options.mcp)
    return options.mcp(request, identity);
  const paths = [
    '/v1/messages/notify',
    '/v1/messages/ask',
    '/v1/messages/get',
    '/v1/messages/cancel',
  ];
  if (request.method !== 'POST' || !paths.includes(new URL(request.url).pathname)) return;
  if (!options.messages) throw new ServiceUnavailable('Back-channel unavailable');
  return messageApi(
    request,
    options.messages,
    principal(identity),
    jobCredential(identity),
    backendSender(identity),
  );
}

async function approvalSettingsRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  if (
    new URL(request.url).pathname !== '/v1/settings/approvals' ||
    !['GET', 'PUT'].includes(request.method)
  )
    return;
  if (!options.approvals) throw new ServiceUnavailable('Approval settings unavailable');
  if (request.method === 'GET') return json(options.approvals.get());
  const value = parseApprovalSettings(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  if (value.mode === 'auto' && !operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for automatic approval' }, 403);
  return json(options.approvals.set(value));
}

async function unlockRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  peer: string | undefined,
): Promise<Response | undefined> {
  if (operationFor(request) !== 'unlock') return;
  if (!options.capabilities) throw new ServiceUnavailable('Capability settings unavailable');
  if (!localOperatorRequest(request, options.config.values.server, peer, identity.kind))
    return json({ error: 'Local operator required' }, 403);
  return capabilityRoute(request, options.capabilities, () => validIdentity(identity));
}

function operatorRequest(request: Request, options: ApiOptions): boolean {
  const origin = request.headers.get('origin');
  if (request.headers.has('authorization') || !origin || !options.origins.has(origin)) return false;
  return options.config.values.auth.mode === 'none' || Boolean(options.browserAuth?.actor(request));
}
async function answerRequest(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response> {
  if (!options.requestAnswer) throw new ServiceUnavailable('Request answers unavailable');
  const answer = parseUserRequestAnswer(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  const record = options.store.record(answer.requestId);
  const data = record?.data as { input?: { correlationId?: string } } | undefined;
  if (
    data?.input?.correlationId === 'approval-mode:auto' &&
    answer.optionId === 'confirm-auto' &&
    !operatorRequest(request, options)
  )
    return json({ error: 'Browser confirmation required for automatic approval' }, 403);
  return json(await options.requestAnswer(answer));
}

function jobsRoute(request: Request, options: ApiOptions, identity: RequestIdentity) {
  const access = jobCredential(identity);
  return agentJobApi(request, {
    ...(options.jobs ? { jobs: options.jobs } : {}),
    sender: identity.sender,
    ...(access ? { access } : {}),
  });
}

async function liveSettingsRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname !== '/v1/settings/live' || !['GET', 'PUT'].includes(request.method)) return;
  const includeCatalog = searchParams.get('catalog') !== 'false';
  if (!options.liveSettings) throw new ServiceUnavailable('Live settings unavailable');
  if (request.method === 'GET') return json(await options.liveSettings.get(includeCatalog));
  if (!operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for Live settings' }, 403);
  const input = parseLiveSettingsInput(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  return json(await options.liveSettings.set(input, includeCatalog));
}

async function earconSettingsRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  if (
    new URL(request.url).pathname !== '/v1/settings/earcons' ||
    !['GET', 'PUT'].includes(request.method)
  )
    return;
  if (!options.earconSettings) throw new ServiceUnavailable('Sound settings unavailable');
  if (request.method === 'GET') return json(options.earconSettings.get());
  if (!operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for sound settings' }, 403);
  const input = parseEarconSettingsInput(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  return json(options.earconSettings.set(input));
}
