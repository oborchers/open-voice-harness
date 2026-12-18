import {
  Conflict,
  parseAttachmentUpload,
  parseTypedMessageInput,
  parseConversationTextModelInput,
} from '@ovh/core';
import type { Store } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type {
  SessionId,
  TypedMessageInput,
  TypedMessage,
  TypedMessageId,
} from '@ovh/core/contracts';
import type { ConversationAttachments } from '@ovh/core/contracts';

export interface ConversationInputControl {
  textModel?(
    id: SessionId,
    change?: { model?: string | null; reasoningEffort?: string | null },
  ): import('@ovh/core/contracts').ConversationTextModelSettings;
  attachments: ConversationAttachments;
  digest: import('@ovh/core/contracts').Digest;
  cancel(id: SessionId, message: TypedMessageId): TypedMessage;
  submit(id: SessionId, input: TypedMessageInput, principal: string, key: string): TypedMessage;
}
/** Bound encoded bytes before JSON decoding. A declared length alone is insufficient. */
async function boundedJson(request: Request, limit: number): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new InputError('Missing JSON body');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > limit) {
        await reader.cancel();
        throw new InputError('Request exceeds profile byte limit');
      }
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(length);
    let position = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, position);
      position += chunk.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw new InputError('Invalid JSON body');
    throw error;
  } finally {
    reader.releaseLock();
  }
}
export function conversationInputApi(
  store: Store,
  folder: string,
  control: ConversationInputControl,
) {
  return async (
    request: Request,
    identity: { principal: string; valid(): boolean },
  ): Promise<Response | undefined> => {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/text-model'))
      return textModelApi(request, identity, { store, folder, control });
    const match =
      /^\/v1\/conversations\/([^/]+)\/(messages|attachments)(?:\/([^/]+))?(\/cancel)?$/.exec(path);
    if (!match) return;
    const conversation = store.conversations.get(folder, parseId('conv', match[1]!));
    const id = conversation.sessionId;
    const item = match[3];
    if (match[4]) {
      if (request.method === 'POST' && match[2] === 'messages' && item)
        return Response.json(control.cancel(id, parseId('txt', item)));
      return;
    }
    if (request.method === 'GET' && item)
      return readItem(store, control, conversation, { kind: match[2]!, item });
    if (request.method !== 'POST' || item) return;
    const key = request.headers.get('idempotency-key') ?? '';
    if (!key.trim()) throw new Conflict('Idempotency-Key required');
    if (match[2] === 'messages') return postMessage(request, control, { id, identity, key });
    const input = parseAttachmentUpload(
      await boundedJson(request, Math.ceil(control.attachments.policy.maxBytes! / 3) * 4 + 8192),
    );
    if (!identity.valid()) return revoked();
    return Response.json(
      store.mutate(
        `${identity.principal}:upload:${id}`,
        key,
        control.digest.hash(JSON.stringify(input)),
        () => control.attachments.upload(id, input),
      ),
    );
  };
}

async function textModelApi(
  request: Request,
  identity: { valid(): boolean },
  { store, folder, control }: { store: Store; folder: string; control: ConversationInputControl },
) {
  const path = new URL(request.url).pathname;
  const modelPath = /^\/v1\/conversations\/([^/]+)\/text-model$/.exec(path);
  if (modelPath && control.textModel) {
    const { sessionId } = store.conversations.get(folder, parseId('conv', modelPath[1]!));
    if (request.method === 'GET')
      return Response.json(control.textModel(sessionId), {
        headers: { 'Cache-Control': 'no-store' },
      });
    if (request.method !== 'PUT') return;
    const change = parseConversationTextModelInput(await boundedJson(request, 4096));
    if (change.model === undefined && change.reasoningEffort === undefined)
      throw new InputError('Choose a model, a reasoning effort or both.');
    if (!identity.valid()) return revoked();
    return Response.json(control.textModel(sessionId, change), {
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}

function readItem(
  store: Store,
  control: ConversationInputControl,
  conversation: import('@ovh/core/contracts').Conversation,
  target: { kind: string; item: string },
) {
  const id = conversation.sessionId;
  if (target.kind === 'messages') {
    const message = store.typed.get(parseId('txt', target.item));
    if (!message || message.conversationId !== conversation.id)
      throw new InputError('Message not found');
    return Response.json(message);
  }
  const attachmentId = parseId('upl', target.item);
  const result = store.acpOutput.download(id, attachmentId);
  if (result) {
    const bytes =
      'text' in result
        ? new TextEncoder().encode(result.text)
        : Uint8Array.from(atob(result.base64), (char) => char.charCodeAt(0));
    return attachmentResponse(result, bytes);
  }
  const file = control.attachments.download(id, attachmentId);
  if ('status' in file) {
    const missing = file.status === 'missing';
    return Response.json(
      { error: missing ? 'Attachment not found' : 'Attachment access denied' },
      { status: missing ? 404 : 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return attachmentResponse(file.attachment, file.bytes);
}

function attachmentResponse(
  attachment: { mediaType: string; name: string },
  bytes: Uint8Array,
): Response {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': attachment.mediaType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
      'Cache-Control': 'no-store',
    },
  });
}
async function postMessage(
  request: Request,
  control: ConversationInputControl,
  target: { id: SessionId; identity: { principal: string; valid(): boolean }; key: string },
) {
  const limit = Math.max(150_000, control.attachments.policy.maxBytes!);
  const input = parseTypedMessageInput(await boundedJson(request, limit));
  if (!input.text.trim() && !input.attachments?.length) throw new InputError('Message is empty');
  if ((input.attachments?.length ?? 0) > control.attachments.policy.maxPerMessage!)
    throw new InputError('Too many attachments');
  for (const attachment of input.attachments ?? [])
    control.attachments.metadata(target.id, attachment);
  if (!target.identity.valid()) return revoked();
  return Response.json(control.submit(target.id, input, target.identity.principal, target.key));
}

function revoked(): Response {
  return Response.json({ error: 'Credential expired or revoked' }, { status: 401 });
}
