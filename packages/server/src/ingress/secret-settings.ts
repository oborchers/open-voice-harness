import { parseProviderCredentialCheck, parseSecretRemoval, parseSecretWrite } from '@ovh/core';
import type { RuntimeConfig, SecretAudit } from '@ovh/core/contracts';
import type { BrowserAuth } from './browser-auth';
import { checkWebBoundary, localOperatorRequest } from './security';
import { htmlPage, timeHtml } from './html-page';
import { SecretWriteLimit } from './secret-limit';

import {
  credentialList,
  writeTarget,
  readSlot,
  checkCredential,
  sharedUses,
  canSeparate,
  removable,
  type CheckRecords,
  type ProviderSnapshot,
  type SecretSlot,
} from './provider-credentials';

interface Options {
  config: RuntimeConfig;
  origins: Set<string>;
  snapshot(): ProviderSnapshot;
  evidence?: CheckRecords;
  browserAuth?: BrowserAuth;
  localNames?: ReadonlySet<string>;
  now(): number;
  /** Every write is audited; `changed` is false when the stored key already had this value. */
  audit(data: SecretAudit, changed: boolean): void;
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
const checkPath = `${listPath}/check`;
function result(message: string, status = 200): Response {
  const heading = status === 200 ? 'Key saved' : 'Keys';
  const body = `<p>${message}</p><a class="action" href="/settings/secrets">Back to Keys</a><a class="secondary" href="/">Conversation</a>`;
  return htmlPage({ title: heading, heading, body }, status, headers);
}
function permitted(request: Request, options: Options): string | Response {
  if (
    !checkWebBoundary(request, options.origins) ||
    (request.method !== 'GET' && !options.origins.has(request.headers.get('origin') ?? ''))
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
function isLocalOperator(request: Request, options: Options, peer: string | undefined) {
  return localOperatorRequest(
    request,
    options.config.server,
    peer,
    options.config.auth.mode === 'none' ? 'local' : 'operator',
  );
}
function canWriteSlot(
  request: Request,
  options: Options,
  slot: SecretSlot,
  peer: string | undefined,
) {
  return (
    !(slot.localOnly || options.localNames?.has(slot.name)) ||
    isLocalOperator(request, options, peer)
  );
}

const failed = (error: string, status: number) =>
  Response.json({ error }, { status, headers: jsonHeaders });

class BodyTooLarge extends Error {}
async function readBody(request: Request) {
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
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function input(request: Request) {
  const form = new URLSearchParams(await readBody(request));
  const fields = Object.fromEntries(form);
  if (form.size !== Object.keys(fields).length) throw new Error('Duplicate field');
  const value = parseSecretWrite(fields);
  if (new TextEncoder().encode(value.value).byteLength > 4096) throw new Error('Invalid value');
  return value;
}

function jsonRequest(request: Request) {
  return request.headers.get('content-type')?.split(';')[0]?.trim() === 'application/json';
}

function formRequest(request: Request) {
  return (
    request.headers.get('content-type')?.split(';')[0]?.trim() ===
    'application/x-www-form-urlencoded'
  );
}

/** The list is JSON like every /v1 route; its errors are too. */
async function listing(request: Request, options: Options, peer: string | undefined) {
  const actor = permitted(request, options);
  if (actor instanceof Response)
    return failed(
      actor.status === 401 ? 'Sign-in required' : 'Settings access forbidden',
      actor.status,
    );
  if (request.method !== 'GET') return failed('Method not allowed', 405);
  try {
    const snapshot = options.snapshot();
    const list = await credentialList(
      snapshot,
      {
        write: (slot) => slot.store !== 'env' && canWriteSlot(request, options, slot, peer),
        separate: isLocalOperator(request, options, peer),
      },
      options.evidence,
    );
    const custom = snapshot.custom && isLocalOperator(request, options, peer);
    return Response.json(
      { ...list, ...(custom ? { customVariables: true } : {}) },
      { headers: jsonHeaders },
    );
  } catch {
    return failed('Keys could not be checked. Check the configured store.', 500);
  }
}

function writeSlot(snapshot: ProviderSnapshot, reference: string) {
  return snapshot.slots.get(reference) ?? snapshot.custom?.(reference);
}

function resolveWrite(
  options: Options,
  body: Awaited<ReturnType<typeof input>>,
  request: Request,
  peer: string,
) {
  const snapshot = options.snapshot();
  const slot = writeSlot(snapshot, body.reference);
  const target = writeTarget(snapshot, body.reference, slot);
  if (body.separate) {
    if (!isLocalOperator(request, options, peer)) return result('Local operator required', 403);
    const use = snapshot.uses?.get(body.reference);
    const local = use?.local;
    if (
      !local ||
      !canSeparate(use, slot, slot ? sharedUses(snapshot.slots, slot).length - 1 : 0) ||
      target !== body.target
    )
      return result('Key source changed. Reload settings.', 409);
    return { slot: local, source: slot, target };
  }
  if (!slot) return result('Unknown credential reference', 400);
  if (!canWriteSlot(request, options, slot, peer)) return result('Local operator required', 403);
  if (slot.store === 'env') return result('Environment store is read-only', 400);
  if (body.target !== target && (body.target || sharedUses(snapshot.slots, slot).length > 1))
    return result('Confirm the affected uses in API keys settings.', 409);
  return { slot, source: slot, target };
}

async function check(request: Request, options: Options, valid: () => boolean): Promise<Response> {
  if (!jsonRequest(request)) return failed('JSON content type required', 415);
  if (Number(request.headers.get('content-length')) > 16384)
    return failed('Request body too large', 413);
  let fields;
  try {
    fields = parseProviderCredentialCheck(JSON.parse(await readBody(request)));
  } catch (error) {
    return error instanceof BodyTooLarge
      ? failed('Request body too large', 413)
      : failed('Invalid check form', 400);
  }
  if (!valid()) return failed('Sign-in expired', 401);
  const { reference, target } = fields;
  const snapshot = options.snapshot();
  const slot = snapshot.slots.get(reference);
  const use = snapshot.uses?.get(reference);
  if (!slot || !use?.check)
    return failed('A model catalog check is unavailable for this source', 400);
  if (target !== writeTarget(snapshot, reference, slot))
    return failed('Key source changed. Reload settings.', 409);
  try {
    const evidence = await checkCredential(slot, use, {
      reference,
      valid,
      evidence: options.evidence,
    });
    return evidence
      ? Response.json(evidence, { headers: jsonHeaders })
      : failed('Sign-in expired', 401);
  } catch {
    return failed('The result could not be saved.', 500);
  }
}

async function storeKey(
  options: Options,
  body: Awaited<ReturnType<typeof input>>,
  context: { request: Request; actor: string; peer: string; valid(): boolean },
) {
  const { request, actor, peer } = context;
  const resolved = resolveWrite(options, body, request, peer);
  if (resolved instanceof Response) return resolved;
  try {
    const stored = await readSlot(resolved.source);
    if (stored.status === 'unreadable')
      return result('The current key source could not be read.', 500);
    if (!context.valid()) return result('Sign-in expired', 401);
    const { slot } = resolved;
    if (body.separate && (await readSlot(slot)).status !== 'missing')
      return result('A separate key already exists or could not be read.', 409);
    if (!context.valid()) return result('Sign-in expired', 401);
    const current = resolveWrite(options, body, request, peer);
    if (current instanceof Response || resolved.target !== current.target)
      return result('Key source changed. Reload settings.', 409);
    await slot.open().set(slot.name, body.value);
    const changed = body.separate || stored.status !== 'unverified' || stored.key !== body.value;
    options.audit({ name: slot.name, store: slot.store, actor }, Boolean(changed));
    return result(`Set. ${timeHtml(options.now())}`);
  } catch {
    return result('Key could not be saved. Check the configured store.', 500);
  }
}
async function removedReference(request: Request) {
  try {
    return parseSecretRemoval(JSON.parse(await readBody(request))).reference;
  } catch {
    return;
  }
}

/** Deletes the key of an agent. Other keys can only be replaced. */
async function removeKey(
  request: Request,
  options: Options,
  context: { peer: string | undefined; valid: () => boolean; limit: SecretWriteLimit },
): Promise<Response> {
  const { peer, valid, limit } = context;
  const actor = permitted(request, options);
  if (actor instanceof Response) return failed('Settings access forbidden', actor.status);
  if (!jsonRequest(request)) return failed('JSON content type required', 415);
  if (!peer || !limit.allow(peer)) return failed('Try again in one minute.', peer ? 429 : 403);
  const reference = await removedReference(request);
  if (reference === undefined) return failed('Invalid removal', 400);
  if (!valid()) return failed('Sign-in expired', 401);
  const snapshot = options.snapshot();
  const slot = snapshot.slots.get(reference);
  // An entry that something else uses too can only be replaced.
  if (
    !slot ||
    !removable(snapshot.uses?.get(reference), slot) ||
    sharedUses(snapshot.slots, slot).length > 1
  )
    return failed('This key cannot be deleted here', 400);
  if (!canWriteSlot(request, options, slot, peer)) return failed('Local operator required', 403);
  try {
    const store = slot.open();
    await store.remove?.(slot.name);
  } catch {
    return failed('The key could not be deleted. Check the configured store.', 500);
  }
  options.audit({ name: slot.name, store: slot.store, actor }, true);
  return listing(new Request(request.url, { headers: request.headers }), options, peer);
}

export function secretSettings(options: Options) {
  const limit = new SecretWriteLimit(() => options.now());
  const checks = new SecretWriteLimit(() => options.now());
  async function write(
    request: Request,
    actor: string,
    peer: string | undefined,
    valid: () => boolean,
  ) {
    if (!formRequest(request)) return result('Form content type required', 415);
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
    return storeKey(options, body, { request, actor, peer, valid });
  }

  return async (
    request: Request,
    peer?: string,
    valid = () => true,
  ): Promise<Response | undefined> => {
    const path = new URL(request.url).pathname;
    if (path === listPath)
      return request.method === 'DELETE'
        ? removeKey(request, options, { peer, valid, limit })
        : listing(request, options, peer);
    if (path !== '/settings/secrets' && path !== checkPath) return;
    const actor = permitted(request, options);
    if (path === checkPath) {
      if (actor instanceof Response) return failed('Settings access forbidden', actor.status);
      if (request.method !== 'POST') return failed('Method not allowed', 405);
      if (!peer || !checks.allow(peer)) return failed('Try again in one minute.', peer ? 429 : 403);
      return check(request, options, valid);
    }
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
