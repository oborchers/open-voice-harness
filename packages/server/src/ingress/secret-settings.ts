import { parseSecretWrite } from '@ovh/core';
import type { RuntimeConfig, SecretAudit, SecretSlotList, SecretStore } from '@ovh/core/contracts';
import type { BrowserAuth } from './browser-auth';
import { checkWebBoundary, localOperatorRequest } from './security';
import { htmlPage, timeHtml } from './html-page';
import { SecretWriteLimit } from './secret-limit';

export interface SecretSlot {
  name: string;
  store: string;
  open(): SecretStore;
}
interface Options {
  config: RuntimeConfig;
  origins: Set<string>;
  slots: ReadonlyMap<string, SecretSlot>;
  browserAuth?: BrowserAuth;
  localNames?: ReadonlySet<string>;
  now(): number;
  audit(data: SecretAudit): void;
}
const headers = { 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' };
const jsonHeaders = {
  ...headers,
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const listPath = '/v1/settings/secrets';
function result(message: string, status = 200): Response {
  const heading = status === 200 ? 'Key saved' : 'Keys';
  const body = `<p>${message}</p><a class="action" href="/settings/secrets">Back to Keys</a><a class="secondary" href="/">Conversation</a>`;
  return htmlPage({ title: heading, heading, body }, status, headers);
}
function permitted(request: Request, options: Options): string | Response {
  if (
    !checkWebBoundary(request, options.origins) ||
    (request.method === 'POST' && !options.origins.has(request.headers.get('origin') ?? ''))
  )
    return result('Foreign Host or Origin', 403);
  if (options.config.auth.mode === 'oidc') {
    const denied = options.browserAuth?.authorize(request);
    if (denied) {
      for (const [name, value] of Object.entries(headers)) denied.headers.set(name, value);
      return denied;
    }
    return options.browserAuth?.actor(request) ?? result('Sign-in required', 403);
  }
  const local = ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(options.config.server.host);
  const forwarded = [...request.headers.keys()].some(
    (name) => name === 'forwarded' || name.startsWith('x-forwarded-'),
  );
  if (
    options.config.auth.mode !== 'none' ||
    !local ||
    options.config.server.public_url ||
    forwarded
  )
    return result('Settings access forbidden', 403);
  return 'local';
}
function canWriteSlot(request: Request, options: Options, slot: SecretSlot, peer: string) {
  return (
    !options.localNames?.has(slot.name) ||
    localOperatorRequest(
      request,
      options.config.server,
      peer,
      options.config.auth.mode === 'none' ? 'local' : 'operator',
    )
  );
}

class BodyTooLarge extends Error {}
async function input(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Empty body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 16384) {
        void reader.cancel().catch(() => {});
        throw new BodyTooLarge();
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (form.size !== 2 || form.getAll('reference').length !== 1 || form.getAll('value').length !== 1)
    throw new Error('Invalid form');
  const value = parseSecretWrite(Object.fromEntries(form));
  if (new TextEncoder().encode(value.value).byteLength > 4096) throw new Error('Invalid value');
  return value;
}
async function list(request: Request, options: Options, peer: string | undefined) {
  const keys: SecretSlotList['keys'] = [];
  for (const [reference, slot] of options.slots)
    keys.push({
      reference,
      name: slot.name,
      store: slot.store,
      set: Boolean(await slot.open().get(slot.name)),
      writable: slot.store !== 'env' && canWriteSlot(request, options, slot, peer ?? ''),
    });
  return Response.json({ keys } satisfies SecretSlotList, { headers: jsonHeaders });
}

/** The list is JSON like every /v1 route; its errors are too. */
async function listing(request: Request, options: Options, peer: string | undefined) {
  const failed = (error: string, status: number) =>
    Response.json({ error }, { status, headers: jsonHeaders });
  const actor = permitted(request, options);
  if (actor instanceof Response)
    return failed(
      actor.status === 401 ? 'Sign-in required' : 'Settings access forbidden',
      actor.status,
    );
  if (request.method !== 'GET') return failed('Method not allowed', 405);
  try {
    return await list(request, options, peer);
  } catch {
    return failed('Keys could not be checked. Check the configured store.', 500);
  }
}

export function secretSettings(options: Options) {
  const limit = new SecretWriteLimit(() => options.now());
  async function write(
    request: Request,
    actor: string,
    peer: string | undefined,
    valid: () => boolean,
  ) {
    if (
      request.headers.get('content-type')?.split(';')[0]?.trim() !==
      'application/x-www-form-urlencoded'
    )
      return result('Form content type required', 415);
    if (!peer) return result('Peer address required', 403);
    if (!limit.allow(peer)) return result('Too many writes. Try again in one minute.', 429);
    if (Number(request.headers.get('content-length')) > 16384)
      return result('Request body too large', 413);
    let body;
    try {
      body = await input(request);
    } catch (error) {
      return error instanceof BodyTooLarge
        ? result('Request body too large', 413)
        : result('Invalid key form', 400);
    }
    if (!valid()) return result('Sign-in expired', 401);
    const slot = options.slots.get(body.reference);
    if (!slot) return result('Unknown profile reference', 400);
    if (!canWriteSlot(request, options, slot, peer)) return result('Local operator required', 403);
    if (slot.store === 'env') return result('Environment store is read-only', 400);
    try {
      await slot.open().set(slot.name, body.value);
      options.audit({ name: slot.name, store: slot.store, actor });
      return result(`Set. ${timeHtml(options.now())}`);
    } catch {
      return result('Key could not be saved. Check the configured store.', 500);
    }
  }
  return async (
    request: Request,
    peer?: string,
    valid = () => true,
  ): Promise<Response | undefined> => {
    const path = new URL(request.url).pathname;
    if (path === listPath) return listing(request, options, peer);
    if (path !== '/settings/secrets') return;
    const actor = permitted(request, options);
    if (actor instanceof Response) return actor;
    if (request.method === 'POST') return write(request, actor, peer, valid);
    if (request.method !== 'GET') return result('Method not allowed', 405);
    // Keys are entered in the web app; old bookmarks keep working.
    return new Response(null, {
      status: 303,
      headers: { ...jsonHeaders, Location: '/settings/api-keys' },
    });
  };
}
