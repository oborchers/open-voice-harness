import type { OperatorInbox } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';

const path = '/v1/inbox';
export function isInboxPath(value: string) {
  return value === path || value.startsWith(`${path}/`);
}
function kindOf(url: URL) {
  const kind = url.searchParams.get('kind');
  if (kind === 'notice' || kind === 'question' || kind === 'result') return kind;
  throw new InputError('Invalid inbox kind');
}
function detailOffset(url: URL) {
  const value = url.searchParams.get('offset');
  if (value === null) return 0;
  const offset = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(offset))
    throw new InputError('Invalid inbox offset');
  return offset;
}
const headers = { 'Cache-Control': 'no-store' };

export function inboxApi(inbox: OperatorInbox) {
  return (request: Request, valid: () => boolean): Response | undefined => {
    const url = new URL(request.url);
    if (!isInboxPath(url.pathname)) return;
    if (request.method === 'GET' && url.pathname === path)
      return Response.json(inbox.page(kindOf(url), url.searchParams.get('cursor')), { headers });
    const match = /^\/v1\/inbox\/([^/]+)(\/hide)?$/.exec(url.pathname);
    if (request.method === 'GET' && match && !match[2])
      return itemResponse(inbox.detail(match[1]!, detailOffset(url)));
    if (request.method === 'PUT' && match?.[2]) {
      if (!valid())
        return Response.json({ error: 'Credential expired or revoked' }, { status: 401, headers });
      return itemResponse(inbox.hide(parseId('msg', match[1]!)));
    }
  };
}

function itemResponse(value: unknown): Response {
  return value === undefined
    ? Response.json({ error: 'Inbox item not found' }, { status: 404, headers })
    : Response.json(value, { headers });
}
