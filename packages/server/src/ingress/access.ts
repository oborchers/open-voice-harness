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
    /^\/v1\/conversations\/[^/]+\/(resume|messages|attachments)$/.test(path)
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
export function listenerRejection(
  request: Request,
  access: ListenerAccess = 'shared',
): Response | undefined {
  if (access === 'shared') return;
  const browser = browserAccess(request);
  if ((access === 'browser' && !browser) || (access === 'api' && browser))
    return Response.json({ error: 'Route not found' }, { status: 404 });
  return undefined;
}
