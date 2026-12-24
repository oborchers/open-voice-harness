import { parseFileLookup, parseFileUpload } from '@ovh/core';
import { revoked, ServiceUnavailable } from './api-errors';
import { attachmentResponse } from './conversation-input-api';
import { principal, senderName, type RequestIdentity } from './credentials';
import { fileMissing, transferPath, type ClientFiles } from './file-client';
import { withKey } from './message-api';
import { readBytes, readJson } from './request-json';

const answer = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const unknownAddress = () =>
  answer({ error: 'Unknown or expired file address. Ask for a new one.' }, 404);

function route(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const match = /^\/v1\/files(?:\/([^/]+))?$/.exec(pathname);
  if (!match || request.method !== (match[1] ? 'GET' : 'POST')) return;
  return { file: match[1], conversation: searchParams.get('conversation_id') };
}

/** The two routes by which a sender with its own credential gets an address for bytes. */
export function fileApi(files?: ClientFiles) {
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const found = route(request);
    if (!found) return;
    if (!files) throw new ServiceUnavailable('Files unavailable');
    const host = request.headers.get('host')!;
    if (found.file) {
      const lookup = { conversation_id: found.conversation, file_id: found.file };
      const ticket = files.download(parseFileLookup(lookup), host);
      return ticket ? answer(ticket) : answer({ error: fileMissing }, 404);
    }
    const body = withKey(await readJson(request), request.headers.get('idempotency-key') ?? '');
    if (!valid()) return revoked();
    const sender = { principal: principal(identity), name: senderName(identity) };
    return answer(await files.upload(sender, parseFileUpload(body), host));
  };
}

/** The bytes themselves. The secret in the path is the only permission these routes check. */
export async function transferApi(request: Request, files?: ClientFiles): Promise<Response> {
  const secret = new URL(request.url).pathname.slice(transferPath.length);
  if (request.method === 'GET') {
    const found = files?.content(secret);
    return found ? attachmentResponse(found.attachment, found.bytes) : unknownAddress();
  }
  const receiver = files?.receiver(secret);
  if (!receiver) return unknownAddress();
  const tooLarge = () =>
    answer({ error: `File is larger than the declared ${receiver.size} bytes` }, 413);
  if (Number(request.headers.get('content-length')) > receiver.size) return tooLarge();
  const bytes = await readBytes(request, receiver.size);
  return bytes ? answer(await receiver.store(bytes)) : tooLarge();
}
