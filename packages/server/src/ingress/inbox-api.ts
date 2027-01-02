import { parseInboxReadChange, parseInboxSeenReport, type OperatorInbox } from '@ovh/core';
import { InvalidInput, parseId } from '@ovh/core/contracts';
import { readJson } from './request-json';

const path = '/v1/inbox';
export function isInboxPath(value: string) {
  return value === path || value.startsWith(`${path}/`);
}
function kindOf(url: URL) {
  const kind = url.searchParams.get('kind');
  if (kind === 'notice' || kind === 'question' || kind === 'result' || kind === 'artifact')
    return kind;
  throw new InvalidInput(
    'Invalid inbox kind: field kind must be one of: notice, question, result, artifact',
  );
}
function readStateOf(url: URL) {
  const values = url.searchParams.getAll('readState');
  if (!values.length) return;
  const [value] = values;
  if (values.length === 1 && (value === 'unread' || value === 'read')) return value;
  throw new InvalidInput(
    'Invalid inbox read state: field readState must be given once, as unread or read',
  );
}
function detailOffset(url: URL) {
  const value = url.searchParams.get('offset');
  if (value === null) return 0;
  const offset = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(offset))
    throw new InvalidInput('Invalid inbox offset: field offset must be a whole number from 0');
  return offset;
}
const headers = { 'Cache-Control': 'no-store' };
const unauthorized = () =>
  Response.json({ error: 'Credential expired or revoked' }, { status: 401, headers });

export function inboxApi(inbox: OperatorInbox) {
  return async (request: Request, valid: () => boolean): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (!isInboxPath(url.pathname)) return;
    if (request.method === 'GET') return read(inbox, url);
    if (request.method === 'POST' && url.pathname === `${path}/read-all`)
      return valid() ? Response.json(inbox.readAll(), { headers }) : unauthorized();
    if (request.method === 'POST' && url.pathname === `${path}/seen`) {
      const report = parseInboxSeenReport(await readJson(request));
      return valid() ? Response.json(inbox.seen(report), { headers }) : unauthorized();
    }
    const match = /^\/v1\/inbox\/([^/]+)(\/(?:hide|read-state))?$/.exec(url.pathname);
    if (request.method !== 'PUT' || !match?.[2]) return;
    if (match[2] === '/read-state') {
      const input = parseInboxReadChange(await readJson(request));
      return valid() ? itemResponse(inbox.setRead(match[1]!, input)) : unauthorized();
    }
    return valid() ? itemResponse(inbox.hide(parseId('msg', match[1]!))) : unauthorized();
  };
}

function read(inbox: OperatorInbox, url: URL): Response | undefined {
  if (url.pathname === path)
    return Response.json(
      inbox.page(kindOf(url), url.searchParams.get('cursor'), readStateOf(url)),
      {
        headers,
      },
    );
  if (url.pathname === `${path}/status`) return Response.json(inbox.status(), { headers });
  const match = /^\/v1\/inbox\/([^/]+)$/.exec(url.pathname);
  if (match) return itemResponse(inbox.detail(match[1]!, detailOffset(url)));
}

function itemResponse(value: unknown): Response {
  return value === undefined
    ? Response.json({ error: 'Inbox item not found' }, { status: 404, headers })
    : Response.json(value, { headers });
}
