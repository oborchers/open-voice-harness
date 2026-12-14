import { parseMcpServerInput } from '@ovh/core';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';
import type { McpSettings, McpSignIn, McpSignOut, RuntimeConfig } from '@ovh/core/contracts';
import { cookie, type BrowserAuth } from './browser-auth';
import { readJson } from './request-json';
import { directLoopbackOrigin } from './security';
import { validIdentity, type CredentialLifetime, type RequestIdentity } from './credentials';

const base = '/v1/settings/mcp';
const callbackPath = `${base}/callback`;
const page = '/settings/mcp';
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

export interface McpBrowserOwner {
  id: string;
  watch?: CredentialLifetime['watch'];
}
export interface McpSettingsControl {
  list(): Promise<McpSettings>;
  begin(
    server: string,
    redirect: string,
    owner: McpBrowserOwner,
  ): Promise<McpSignIn | 'failed' | 'locked' | undefined>;
  finish(state: string, callback: string, owner: string): Promise<boolean | 'locked'>;
  signOut(server: string): Promise<boolean | 'locked'>;
}

interface Context {
  control: McpSettingsControl;
  server: RuntimeConfig['server'];
  identity: RequestIdentity;
  browserAuth: BrowserAuth | undefined;
  peer: string | undefined;
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
const grantLocked = () => json({ error: mcpGrantLockTimeoutMessage }, 409);

export async function mcpSettingsRoute(request: Request, context: Context): Promise<Response> {
  const url = new URL(request.url);
  const origin = browserOrigin(request, context);
  if (!origin) return json({ error: 'Browser operator required' }, 403);
  const { control, browserAuth, identity } = context;
  if (url.pathname === base) return json(await control.list());
  const session = browserAuth?.authenticatedSession(request);
  if (url.pathname === callbackPath) return finish(url, origin, control, request, session?.id);
  if (request.headers.get('origin') !== origin)
    return json({ error: 'Same-origin browser request required' }, 403);
  const { server } = parseMcpServerInput(await readJson(request));
  if (!validIdentity(identity)) return json({ error: 'Browser session expired' }, 401);
  if (url.pathname === `${base}/sign-out`) return signOut(control, server);
  const owner =
    session && identity.kind === 'operator'
      ? { id: session.id, watch: identity.watch }
      : { id: crypto.randomUUID() };
  const result = await control.begin(server, origin + callbackPath, owner);
  if (result === undefined) return json({ error: 'Configured OAuth server not found' }, 404);
  if (result === 'locked') return grantLocked();
  if (result === 'failed')
    return json({ error: 'Could not start sign-in. Check the server’s OAuth settings.' }, 502);
  const response = json(result);
  if (!session) {
    const state = new URL(result.authorizationUrl).searchParams.get('state')!;
    response.headers.set('Set-Cookie', flowCookie(state, owner.id, 300));
  }
  return response;
}

async function signOut(control: McpSettingsControl, server: string) {
  const signedOut = await control.signOut(server);
  if (signedOut === 'locked') return grantLocked();
  return signedOut
    ? json({ signedOut: true } satisfies McpSignOut)
    : json({ error: 'Configured OAuth server not found' }, 404);
}

function browserOrigin(request: Request, { server, identity, peer }: Context): string | undefined {
  if (identity.kind === 'operator') return new URL(server.public_url!).origin;
  if (identity.kind === 'local') return directLoopbackOrigin(request, server, peer);
}

const cookieName = (state: string) => `ovh_mcp_${state}`;
const flowCookie = (state: string, value: string, seconds: number) =>
  `${cookieName(state)}=${value}; Path=${callbackPath}; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;

async function finish(
  url: URL,
  origin: string,
  control: McpSettingsControl,
  request: Request,
  session: string | undefined,
) {
  const state = url.searchParams.get('state') ?? '';
  const validState = /^[A-Za-z0-9_-]{43}$/.test(state);
  const owner = validState ? (session ?? cookie(request, cookieName(state))) : '';
  const result = owner
    ? await control.finish(state, origin + callbackPath + url.search, owner)
    : false;
  const status = result === 'locked' ? 'lock-failed' : result ? 'ok' : 'failed';
  const response = new Response(null, {
    status: 303,
    headers: { ...headers, Location: `${page}?signin=${status}` },
  });
  if (!session && owner) response.headers.set('Set-Cookie', flowCookie(state, '', 0));
  return response;
}
