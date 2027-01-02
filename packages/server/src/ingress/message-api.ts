import { InvalidInput } from '@ovh/core/contracts';
import { readJson } from './request-json';
import { parseAsk, parseMessageLookup } from '@ovh/core';
import type { Messages } from '@ovh/core';
import type { ApiCredential, CredentialLifetime } from './credentials';

export async function webhookNoticeApi(
  request: Request,
  messages: Messages,
  owner: string,
  credential?: ApiCredential,
): Promise<Response> {
  if (!credential) return Response.json({ error: 'Bearer token required' }, { status: 401 });
  const body: unknown = await readJson(request);
  if (!credential.valid()) return expiredResponse();
  const sender =
    credential.kind === 'oauth-client'
      ? (credential.displayName ?? credential.sender)
      : credential.sender;
  return Response.json(messages.webhookNotice(body, owner, sender));
}

/** A short call always returns the durable handle; waiting never owns the question. */
export async function messageApi(
  request: Request,
  messages: Messages,
  owner: string,
  credential?: CredentialLifetime,
  backend?: string,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  const body: unknown = await readJson(request);
  if (credential?.valid() === false) return expiredResponse();
  if (path === '/v1/messages/get' || path === '/v1/messages/cancel') {
    const id = parseMessageLookup(body).message_id;
    return Response.json(
      path === '/v1/messages/cancel' ? messages.cancel(id, owner) : messages.get(id, owner),
    );
  }
  const value = withKey(body, request.headers.get('idempotency-key') ?? '');
  if (path === '/v1/messages/notify') return Response.json(messages.notify(value, owner, backend));
  const input = parseAsk(value);
  const view = messages.ask(input, owner, backend);
  const expired = new AbortController();
  const unwatch = credential?.watch(() => expired.abort());
  try {
    const signal = AbortSignal.any([request.signal, expired.signal]);
    const answer = await messages.wait(view.message.id, input.wait_seconds ?? 0, signal);
    return credential?.valid() === false ? expiredResponse() : Response.json(answer);
  } finally {
    unwatch?.();
  }
}
function expiredResponse(): Response {
  return Response.json({ error: 'Credential expired or revoked' }, { status: 401 });
}

/** The header names the key of a body that has none. */
export function withKey(value: unknown, key: string): unknown {
  if (!key || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  if ('idempotency_key' in value && value.idempotency_key !== key)
    throw new InvalidInput(
      'Idempotency keys differ: field idempotency_key and the Idempotency-Key header',
    );
  return { ...value, idempotency_key: key };
}
