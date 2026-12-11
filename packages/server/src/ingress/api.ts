import type { BrowserAuth } from './browser-auth';
import { messageApi } from './message-api';
import {
  Conflict,
  CursorExpired,
  parseConnection,
  parseAgentEvent,
  parseUserRequestAnswer,
} from '@ovh/core';
import type { Store, Tokens, Messages } from '@ovh/core';
import type { EffectiveConfig, SessionId, AgentEvent, RequestAnswer } from '@ovh/core/contracts';
import { checkWebBoundary } from './security';
import { eventStream } from './events';

export interface ApiOptions {
  store: Store;
  tokens: Tokens;
  config: EffectiveConfig;
  sessionId: SessionId;
  origins: Set<string>;
  openapi: object;
  messages?: Messages;
  mcp?: (request: Request, sender: string) => Promise<Response>;
  agentEvents?: (event: AgentEvent, sender: string) => void;
  requestAnswer?: (answer: RequestAnswer) => Promise<RequestAnswer>;
  browserAuth?: BrowserAuth;
  settings?: (request: Request, peer?: string) => Promise<Response | undefined>;
  assets?: (request: Request) => Promise<Response | undefined>;
}
const json = (value: unknown, status = 200) => Response.json(value, { status });
export function rejection(request: Request, options: ApiOptions): Response | undefined {
  if (!checkWebBoundary(request, options.origins))
    return json({ error: 'Foreign Host or Origin' }, 403);
  if (
    options.config.values.auth.mode === 'none' &&
    ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((name) =>
      request.headers.has(name),
    )
  )
    return json({ error: 'Unauthenticated proxy requests are forbidden' }, 403);
  const path = new URL(request.url).pathname;
  if (
    options.browserAuth &&
    (path === '/v1/audio' || browserRead(request) || (!path.startsWith('/v1/') && path !== '/mcp'))
  )
    return (path === '/v1/audio' || browserRead(request)) && authenticate(request, options)
      ? undefined
      : options.browserAuth.authorize(request);
  if (options.config.values.auth.mode !== 'none' && !authenticate(request, options))
    return json({ error: 'Bearer token required' }, 401);
  return undefined;
}
function browserRead(request: Request): boolean {
  return (
    request.method === 'GET' &&
    ['/v1/session', '/v1/events'].includes(new URL(request.url).pathname)
  );
}
function authenticate(request: Request, options: ApiOptions): string | undefined {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) return undefined;
  return options.tokens.sender(header.slice(7));
}
function cursor(request: Request, url: URL): number {
  const raw = request.headers.get('last-event-id') ?? url.searchParams.get('after') ?? '0';
  if (!/^\d+$/.test(raw)) throw new Error('Invalid event cursor');
  return Number(raw);
}
export function api(options: ApiOptions): (request: Request, peer?: string) => Promise<Response> {
  let session = options.sessionId;
  const folder = options.store.snapshot(session).session.folder;
  async function route(request: Request, sender: string): Promise<Response> {
    const url = new URL(request.url);
    const key = request.headers.get('idempotency-key') ?? '';
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /v1/openapi.json':
        return json(options.openapi);
      case 'GET /v1/config/effective':
        return json(options.config);
      case 'GET /v1/session':
        return json(options.store.snapshot(readSession(request, options, session)));
      case 'POST /v1/session': {
        let createdId: SessionId | undefined;
        const result = options.store.mutate(
          `${sender}:${url.pathname}:${folder}`,
          key,
          'new-session',
          () => {
            const created = options.store.create(folder);
            createdId = created.id;
            return options.store.snapshot(created.id);
          },
        );
        if (createdId) session = createdId;
        return json(result);
      }
      case 'POST /v1/session/connections': {
        const input = parseConnection(await request.json());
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
        if (!options.agentEvents) throw new Error('Agent ingress unavailable');
        const event = parseAgentEvent(await request.json());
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
      case 'POST /v1/requests/answer': {
        if (!options.requestAnswer) throw new Error('Request answers unavailable');
        return json(await options.requestAnswer(parseUserRequestAnswer(await request.json())));
      }
      case 'GET /v1/events':
        return readEvents(request, url, options);
      default:
        return (await options.assets?.(request)) ?? json({ error: 'Route not found' }, 404);
    }
  }
  return apiHandler(options, route);
}
function readSession(request: Request, options: ApiOptions, current: SessionId): SessionId {
  return options.browserAuth && !authenticate(request, options) ? options.sessionId : current;
}
function readEvents(request: Request, url: URL, options: ApiOptions): Response {
  const auth =
    options.browserAuth && !authenticate(request, options) ? options.browserAuth : undefined;
  return eventStream(options.store, cursor(request, url), request.signal, {
    ...(auth
      ? {
          limit: options.config.values.profile.event_replay_limit ?? 10000,
          sessionId: options.sessionId,
          watch: (expired: () => void) => auth.watch(request, expired),
        }
      : {}),
  });
}
function apiHandler(
  options: ApiOptions,
  route: (request: Request, sender: string) => Promise<Response>,
) {
  return async (request: Request, peer?: string) => {
    const rejected =
      (await options.settings?.(request, peer)) ??
      (await browserRoute(request, options)) ??
      rejection(request, options);
    if (rejected) return rejected;
    const sender = authenticate(request, options);
    try {
      return (
        (await messagesRoute(request, options, sender ?? 'local')) ??
        (await route(request, sender ?? 'local'))
      );
    } catch (error) {
      const status = error instanceof Conflict ? 409 : error instanceof CursorExpired ? 410 : 400;
      return json({ error: error instanceof Error ? error.message : 'Invalid request' }, status);
    }
  };
}

async function messagesRoute(
  request: Request,
  options: ApiOptions,
  sender: string,
): Promise<Response | undefined> {
  if (new URL(request.url).pathname === '/mcp' && options.mcp) return options.mcp(request, sender);
  const paths = ['/v1/messages/notify', '/v1/messages/ask', '/v1/messages/get'];
  if (request.method !== 'POST' || !paths.includes(new URL(request.url).pathname)) return;
  if (!options.messages) throw new Error('Back-channel unavailable');
  return messageApi(request, options.messages, sender);
}

async function browserRoute(request: Request, options: ApiOptions): Promise<Response | undefined> {
  if (options.browserAuth && checkWebBoundary(request, options.origins))
    return options.browserAuth.route(request);
  return undefined;
}
