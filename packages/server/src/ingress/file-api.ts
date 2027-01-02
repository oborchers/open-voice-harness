import { parseFileLookup, parseFileUpload } from '@ovh/core';
import { revoked, ServiceUnavailable } from './api-errors';
import { attachmentResponse } from './conversation-input-api';
import { principal, senderName, type RequestIdentity } from './credentials';
import { ownPage } from './desk-call';
import { fileMissing, transferPath, type ClientFiles } from './file-client';
import { withKey } from './message-api';
import { readBytes, readJson } from './request-json';

const answer = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const unknownAddress = () =>
  answer({ error: 'Unknown or expired file address. Ask for a new one.' }, 404);

function route(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const match = /^\/v1\/files(?:\/([^/]+)(\/content)?)?$/.exec(pathname);
  if (!match || request.method !== (match[1] ? 'GET' : 'POST')) return;
  const conversation = searchParams.get('conversation_id');
  return { file: match[1], bytes: !!match[2], conversation };
}

/** The user reads every basis file, a sender its own. */
function asReader(request: Request, identity: RequestIdentity, user: () => boolean) {
  const call = { request, identity, url: new URL(request.url), valid: () => true, isUser: user };
  return ownPage(call) ? undefined : principal(identity);
}

/**
 * The routes by which a sender with its own credential gets an address for bytes, and by which
 * the user looks at a basis file.
 */
export function fileApi(files: ClientFiles | undefined, isUser: (request: Request) => boolean) {
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const found = route(request);
    if (!found) return;
    if (!files) throw new ServiceUnavailable('Files unavailable');
    const host = request.headers.get('host')!;
    if (found.file) {
      const { file, conversation } = found;
      const lookup = parseFileLookup({
        file_id: file,
        ...(conversation === null ? {} : { conversation_id: conversation }),
      });
      const as = asReader(request, identity, () => isUser(request));
      const result = found.bytes
        ? files.read(lookup.file_id, as)
        : files.download(lookup, host, as);
      if (!result) return answer({ error: fileMissing }, 404);
      return 'bytes' in result
        ? attachmentResponse(result.attachment, result.bytes)
        : answer(result);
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
