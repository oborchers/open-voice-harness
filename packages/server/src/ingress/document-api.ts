import {
  DocumentMissing,
  parseDocumentFinish,
  parseDocumentPut,
  parseDocumentRead,
  type Documents,
} from '@ovh/core';
import { InputError, InvalidInput, parseId } from '@ovh/core/contracts';
import type { RequestIdentity } from './credentials';
import { author, body, deskRequest, json, reader, type DeskCall } from './desk-call';

/** The documents of the working folder that a server works in, as REST and MCP reach them. */
export interface DocumentDesk {
  documents: Documents;
  folder: string;
}

interface Call extends DeskCall {
  desk: DocumentDesk;
}

function list({ desk, url, ...call }: Call): Response {
  const query = parseDocumentRead(Object.fromEntries(url.searchParams));
  if (query.id) throw new InputError('Read one document at /v1/documents/{id}');
  return json(desk.documents.list(desk.folder, query, reader({ url, ...call })));
}

async function put(call: Call): Promise<Response> {
  const input = parseDocumentPut(await body(call));
  return json(call.desk.documents.put(call.desk.folder, input, author(call)));
}

async function finish(call: Call, id: ReturnType<typeof parseId<'doc'>>): Promise<Response> {
  const input = parseDocumentFinish(await body(call));
  if (input.id && input.id !== id) throw new InvalidInput('The document IDs differ');
  const { documents, folder } = call.desk;
  return json(documents.finish(folder, { ...input, id }, reader(call)));
}

function dispatch(call: Call): Response | Promise<Response> | undefined {
  const { method } = call.request;
  const path = call.url.pathname;
  if (path === '/v1/documents') {
    if (method === 'GET') return list(call);
    return method === 'POST' ? put(call) : undefined;
  }
  const match = /^\/v1\/documents\/([^/]+)(\/finish)?$/.exec(path);
  if (!match) return;
  const [, named, action] = match;
  const id = parseId('doc', named!);
  if (method === 'GET' && !action)
    return json(call.desk.documents.get(call.desk.folder, id, reader(call)));
  if (method === 'POST' && action) return finish(call, id);
}

/** Senders publish documents; the user reads them and either of the two finishes one. */
export function documentApi(desk: DocumentDesk, isUser: (request: Request) => boolean) {
  return (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const url = new URL(request.url);
    // Any other path is answered at once, without another step of the promise chain.
    if (!url.pathname.startsWith('/v1/documents')) return;
    return deskRequest({ request, url, identity, valid }, isUser, async (call) => {
      try {
        return await dispatch({ ...call, desk });
      } catch (error) {
        if (error instanceof DocumentMissing) return json({ error: error.message }, 404);
        throw error;
      }
    });
  };
}
