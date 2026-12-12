import { InputError } from '@ovh/core/contracts';
import { readJson } from './request-json';
import { conversationInputApi } from './conversation-input-api';
import type { ConversationInputControl } from './conversation-input-api';
import { conversationApi, isConversationPath, ConversationBusy } from './conversation-api';
import type { ConversationControl } from './conversation-api';
import type { BrowserAuth } from './browser-auth';
import { agentJobApi } from './agent-job-api';
import type { AgentJobs } from './mcp-jobs';
import { messageApi } from './message-api';
import {
  Conflict,
  RequestAnswerConflict,
  CursorExpired,
  ConversationMissing,
  parseConnection,
  parseAgentEvent,
  parseUserRequestAnswer,
  parseApprovalSettings,
  parseLiveSettingsInput,
  parseEarconSettingsInput,
} from '@ovh/core';
import type { Store, Tokens, Messages } from '@ovh/core';
import type {
  EffectiveConfig,
  PublicConfig,
  SessionId,
  AgentEvent,
  RequestAnswer,
  ApprovalSettings,
  ResolvedLive,
} from '@ovh/core/contracts';
import { checkWebBoundary } from './security';
import { browserAccess, listenerRejection, oauthRoute, remoteOperation } from './access';
import { credential, jobCredential, type RequestIdentity, type RemoteOAuth } from './credentials';
import type { ListenerAccess } from './access';
import { eventStream } from './events';

export interface ApiOptions {
  access?: ListenerAccess;
  store: Store;
  conversations?: ConversationControl;
  conversationInputs?: ConversationInputControl;
  tokens: Tokens;
  config: EffectiveConfig;
  publicConfig?: () => PublicConfig;
  resolveLive(): Pick<ResolvedLive, 'transport'>;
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
    get(): Promise<import('@ovh/core/contracts').LiveSettings>;
    set(
      value: import('@ovh/core/contracts').LiveSettingsInput,
    ): Promise<import('@ovh/core/contracts').LiveSettings>;
  };
  approvals?: { get(): ApprovalSettings; set(value: ApprovalSettings): ApprovalSettings };
  browserAuth?: BrowserAuth;
  settings?: (request: Request, peer?: string) => Promise<Response | undefined>;
  assets?: (request: Request) => Promise<Response | undefined>;
}
class ServiceUnavailable extends Error {}
const json = (value: unknown, status = 200) => Response.json(value, { status });
export function rejection(request: Request, options: ApiOptions): Response | undefined {
  const boundary = boundaryRejection(request, options);
  if (boundary) return boundary;
  const result = authenticate(request, options);
  if (result instanceof Response) return result;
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
function authenticate(request: Request, options: ApiOptions): RequestIdentity | Response {
  const access = credential(request, options);
  if (access) return access;
  if (options.access === 'browser' && options.remoteOAuth && remoteOperation(request)) {
    const challenge = options.remoteOAuth.challenge(request.headers.has('authorization'));
    return Response.json(
      { error: 'OAuth access token required' },
      {
        status: 401,
        headers: { 'WWW-Authenticate': challenge, 'Cache-Control': 'no-store' },
      },
    );
  }
  if (options.browserAuth && browserAccess(request)) {
    const session = options.browserAuth.authenticate(request);
    return session instanceof Response
      ? session
      : { kind: 'operator', sender: `${session.claim}:${session.value}` };
  }
  if (options.config.values.auth.mode !== 'none')
    return json({ error: 'Bearer token required' }, 401);
  return { kind: 'local', sender: 'local' };
}

function routeSender(request: Request, identity: RequestIdentity): string {
  return identity.kind === 'operator' && !isConversationPath(new URL(request.url).pathname)
    ? 'local'
    : identity.sender;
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
  const conversations = async (request: Request, sender: string) =>
    (await inputs?.(request, sender)) ?? state.conversations(request, sender);
  async function route(request: Request, identity: RequestIdentity): Promise<Response> {
    const sender = routeSender(request, identity);
    const conversation = await conversations(request, sender);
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
        return json(options.store.snapshot(state.read(identity)));
      case 'POST /v1/session/connections': {
        const input = parseConnection(await readJson(request));
        return json(
          options.store.mutate(
            `${sender}:${url.pathname}:${folder}`,
            key,
            JSON.stringify(input),
            () => options.store.connect(session, input.kind),
          ),
        );
      }
      case 'POST /v1/agents/events': {
        if (!options.agentEvents) throw new ServiceUnavailable('Agent ingress unavailable');
        const event = parseAgentEvent(await readJson(request));
        return json(
          options.store.mutate(
            `${sender}:agent-event:${session}`,
            key,
            JSON.stringify(event),
            () => {
              options.agentEvents!(event, sender);
              return { accepted: true };
            },
          ),
        );
      }
      case 'POST /v1/requests/answer':
        return answerRequest(request, options);
      case 'GET /v1/events':
        return readEvents(request, url, options, identity, state.current);
      default:
        return (await options.assets?.(request)) ?? json({ error: 'Route not found' }, 404);
    }
  }
  return apiHandler(options, route);
}
function apiState(options: ApiOptions) {
  let session = options.sessionId;
  const folder = options.store.snapshot(session).session.folder;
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
      transport: () => options.resolveLive().transport,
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
  const auth = identity.kind === 'operator' ? options.browserAuth : undefined;
  return eventStream(
    options.store,
    cursor(request, url, options.store.watermark()),
    request.signal,
    {
      limit: options.config.values.profile.event_replay_limit ?? 10000,
      ...(auth
        ? {
            currentSession: options.conversations ? current : () => options.sessionId,
            watch: (expired: () => void) => auth.watch(request, expired),
          }
        : {}),
    },
  );
}
function apiHandler(
  options: ApiOptions,
  route: (request: Request, identity: RequestIdentity) => Promise<Response>,
) {
  return async (request: Request, peer?: string) => {
    try {
      const boundary = boundaryRejection(request, options);
      if (boundary) return boundary;
      const special = await specialRoute(request, options, peer);
      if (special) return special;
      const identity = authenticate(request, options);
      if (identity instanceof Response) return identity;
      return (
        (await earconSettingsRoute(request, options)) ??
        (await liveSettingsRoute(request, options)) ??
        (await approvalSettingsRoute(request, options)) ??
        (await jobsRoute(request, options, identity)) ??
        (await messagesRoute(request, options, identity)) ??
        (await route(request, identity))
      );
    } catch (error) {
      return apiError(error);
    }
  };
}

function apiError(error: unknown): Response {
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
    console.error('Internal API error', error);
    return json({ error: 'Internal server error' }, status);
  }
  return json({ error: (error as Error).message }, status);
}

async function messagesRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  if (new URL(request.url).pathname === '/mcp' && options.mcp)
    return options.mcp(request, identity);
  const paths = ['/v1/messages/notify', '/v1/messages/ask', '/v1/messages/get'];
  if (request.method !== 'POST' || !paths.includes(new URL(request.url).pathname)) return;
  if (!options.messages) throw new ServiceUnavailable('Back-channel unavailable');
  return messageApi(request, options.messages, routeSender(request, identity));
}

async function approvalSettingsRoute(
  request: Request,
  options: ApiOptions,
): Promise<Response | undefined> {
  if (
    new URL(request.url).pathname !== '/v1/settings/approvals' ||
    !['GET', 'PUT'].includes(request.method)
  )
    return;
  if (!options.approvals) throw new ServiceUnavailable('Approval settings unavailable');
  if (request.method === 'GET') return json(options.approvals.get());
  const value = parseApprovalSettings(await readJson(request));
  if (value.mode === 'auto' && !operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for automatic approval' }, 403);
  return json(options.approvals.set(value));
}

function operatorRequest(request: Request, options: ApiOptions): boolean {
  const origin = request.headers.get('origin');
  if (request.headers.has('authorization') || !origin || !options.origins.has(origin)) return false;
  return options.config.values.auth.mode === 'none' || Boolean(options.browserAuth?.actor(request));
}
async function answerRequest(request: Request, options: ApiOptions): Promise<Response> {
  if (!options.requestAnswer) throw new ServiceUnavailable('Request answers unavailable');
  const answer = parseUserRequestAnswer(await readJson(request));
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
    sender: routeSender(request, identity),
    ...(access ? { access } : {}),
  });
}

async function specialRoute(
  request: Request,
  options: ApiOptions,
  peer?: string,
): Promise<Response | undefined> {
  if (oauthRoute(request)) return options.remoteOAuth?.route(request);
  return (await options.settings?.(request, peer)) ?? (await options.browserAuth?.route(request));
}

async function liveSettingsRoute(
  request: Request,
  options: ApiOptions,
): Promise<Response | undefined> {
  if (
    new URL(request.url).pathname !== '/v1/settings/live' ||
    !['GET', 'PUT'].includes(request.method)
  )
    return;
  if (!options.liveSettings) throw new ServiceUnavailable('Live settings unavailable');
  if (request.method === 'GET') return json(await options.liveSettings.get());
  if (!operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for Live settings' }, 403);
  return json(await options.liveSettings.set(parseLiveSettingsInput(await readJson(request))));
}

async function earconSettingsRoute(
  request: Request,
  options: ApiOptions,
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
  return json(options.earconSettings.set(parseEarconSettingsInput(await readJson(request))));
}
