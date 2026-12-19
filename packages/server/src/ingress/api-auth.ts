import type { ApiOptions } from './api-options';
import type { BrowserAuth } from './browser-auth';
import { checkWebBoundary, isLoopback } from './security';
import { allowed, listenerRejection, remoteOperation, type Operation } from './access';
import { credential, type RequestIdentity } from './credentials';
import { setupRequired } from './setup';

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

export async function liveRejection(options: ApiOptions): Promise<Response | undefined> {
  const reason = await options.setup?.issue();
  if (reason) return setupRequired(reason);
}

export function boundaryRejection(request: Request, options: ApiOptions): Response | undefined {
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

export function authenticatedOperation(
  request: Request,
  options: ApiOptions,
  operation: Operation,
) {
  const identity = authenticate(request, options, operation);
  if (identity instanceof Response) return identity;
  if (!allowed(identity.kind, operation, options.access))
    return json({ error: 'Operation forbidden' }, 403);
  return identity;
}

export function operatorRequest(request: Request, options: ApiOptions): boolean {
  const origin = request.headers.get('origin');
  if (request.headers.has('authorization') || !origin || !options.origins.has(origin)) return false;
  return options.config.values.auth.mode === 'none' || Boolean(options.browserAuth?.actor(request));
}
