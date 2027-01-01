import { revoked } from './api-errors';
import { principal, senderName, type RequestIdentity } from './credentials';
import { readJson } from './request-json';

/** What decisions and documents share over REST: who calls, and as whom it reads. */
export interface DeskCall {
  request: Request;
  url: URL;
  identity: RequestIdentity;
  valid: () => boolean;
  /** Whether the request is the user's own. */
  isUser: () => boolean;
}

export const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * The signed-in user, or without sign-in a page of OVH itself: a browser names no origin when it
 * reads from its own server, but says that the request is of the same origin.
 */
export function ownPage({ identity, request, isUser }: DeskCall): boolean {
  if (identity.kind === 'operator') return true;
  return (
    identity.kind === 'local' &&
    (request.headers.get('sec-fetch-site') === 'same-origin' || isUser())
  );
}

/** The user reads without sending anything on; every other reader is a sender. */
export function reader(call: DeskCall): { principal?: string } {
  return ownPage(call) ? {} : { principal: principal(call.identity) };
}

export const author = ({ identity }: DeskCall) => ({
  principal: principal(identity),
  name: senderName(identity),
});

class Revoked extends Error {}

export async function body(call: DeskCall): Promise<unknown> {
  const value = await readJson(call.request);
  if (!call.valid()) throw new Revoked();
  return value;
}

/** Runs one request. A credential that was revoked while its body arrived gets nothing done. */
export async function deskRequest(
  parts: { request: Request; identity: RequestIdentity; valid: () => boolean },
  isUser: (request: Request) => boolean,
  run: (call: DeskCall) => Response | Promise<Response | undefined> | undefined,
): Promise<Response | undefined> {
  const { request, identity } = parts;
  const user = () => identity.kind === 'operator' || isUser(request);
  try {
    return await run({ ...parts, url: new URL(request.url), isUser: user });
  } catch (error) {
    if (error instanceof Revoked) return revoked();
    throw error;
  }
}
