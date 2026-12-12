export type ListenerAccess = 'shared' | 'browser' | 'api';

// Only existing browser operations are exceptions. New API paths stay private.
const browserOperations = new Set([
  'GET /v1/session',
  'GET /v1/events',
  'GET /v1/audio',
  'GET /v1/settings/earcons',
  'PUT /v1/settings/earcons',
  'GET /v1/settings/live',
  'PUT /v1/settings/live',
  'GET /v1/settings/approvals',
  'PUT /v1/settings/approvals',
  'POST /v1/requests/answer',
  'GET /v1/conversations',
  'POST /v1/conversations',
]);
export function browserAccess(request: Request): boolean {
  const path = new URL(request.url).pathname;
  if (browserOperations.has(`${request.method} ${path}`)) return true;
  if (['GET', 'DELETE'].includes(request.method) && /^\/v1\/conversations\/[^/]+$/.test(path))
    return true;
  if (
    request.method === 'POST' &&
    /^\/v1\/conversations\/[^/]+\/(resume|messages(\/[^/]+\/cancel)?|attachments)$/.test(path)
  )
    return true;
  if (
    request.method === 'GET' &&
    /^\/v1\/conversations\/[^/]+\/(messages|attachments)\/[^/]+$/.test(path)
  )
    return true;
  return !(
    path === '/v1' ||
    path.startsWith('/v1/') ||
    path === '/mcp' ||
    path.startsWith('/mcp/')
  );
}
const remoteOperations = new Set([
  'POST /v1/messages/notify',
  'POST /v1/messages/ask',
  'POST /v1/messages/get',
  'POST /v1/agents/submit',
  'POST /v1/agents/status',
  'POST /v1/agents/result',
  'POST /v1/agents/cancel',
]);

export function remoteOperation(request: Request): boolean {
  const path = new URL(request.url).pathname;
  return path === '/mcp' || remoteOperations.has(`${request.method} ${path}`);
}

export function oauthRoute(request: Request): boolean {
  const path = new URL(request.url).pathname;
  return (
    path === '/oauth' ||
    path.startsWith('/oauth/') ||
    path.startsWith('/.well-known/oauth-') ||
    /^\/(authorize|register|token|revoke)(?:\/|$)/.test(path)
  );
}

export function listenerRejection(
  request: Request,
  access: ListenerAccess = 'shared',
  remote = false,
): Response | undefined {
  const oauth = oauthRoute(request);
  if (oauth ? access === 'browser' && remote : access === 'shared') return;
  if (!oauth && access === 'api' && !browserAccess(request)) return;
  if (
    !oauth &&
    access === 'browser' &&
    (browserAccess(request) || (remote && remoteOperation(request)))
  )
    return;
  return Response.json({ error: 'Route not found' }, { status: 404 });
}
