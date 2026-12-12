import { InputError } from '@ovh/core/contracts';
import { readJson } from './request-json';
import { parseAsk, parseMessageLookup } from '@ovh/core';
import type { Messages } from '@ovh/core';

/** A short call always returns the durable handle; waiting never owns the question. */
export async function messageApi(
  request: Request,
  messages: Messages,
  sender: string,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  const body: unknown = await readJson(request);
  if (path === '/v1/messages/get')
    return Response.json(messages.get(parseMessageLookup(body).message_id, sender));
  const value = withKey(body, request.headers.get('idempotency-key') ?? '');
  if (path === '/v1/messages/notify') return Response.json(messages.notify(value, sender));
  const input = parseAsk(value);
  const view = messages.ask(input, sender);
  return Response.json(
    await messages.wait(view.message.id, input.wait_seconds ?? 0, request.signal),
  );
}
function withKey(value: unknown, key: string): unknown {
  if (!key || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  if ('idempotency_key' in value && value.idempotency_key !== key)
    throw new InputError('Idempotency keys differ');
  return { ...value, idempotency_key: key };
}
