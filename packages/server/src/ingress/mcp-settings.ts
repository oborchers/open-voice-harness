import {
  parseMcpConnectionCheckInput,
  parseMcpConnectionInput,
  parseMcpEnabledInput,
  parseMcpSelectionInput,
  parseMcpServerInput,
} from '@ovh/core';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';
import type {
  McpSettings,
  McpConnectionInput,
  McpConnectionChange,
  McpConnectionCheck,
  McpConnectionCheckInput,
  McpEnabledInput,
  McpSelectionInput,
  McpSignIn,
  McpSignOut,
  McpToolReload,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { cookie, type BrowserAuth } from './browser-auth';
import { readJson } from './request-json';
import { directLoopbackOrigin, localOperatorRequest } from './security';
import { validIdentity, type CredentialLifetime, type RequestIdentity } from './credentials';

const base = '/v1/settings/mcp';
const callbackPath = `${base}/callback`;
const page = '/settings/mcp';
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const managementPaths = new Set(
  ['connection', 'enabled', 'selection', 'check-saved'].map((action) => `${base}/${action}`),
);

interface McpBrowserOwner {
  id: string;
  watch?: CredentialLifetime['watch'];
}
export interface McpSettingsControl {
  list(canManage: boolean): Promise<McpSettings>;
  save(input: McpConnectionInput): McpConnectionChange;
  setEnabled(input: McpEnabledInput): Promise<McpConnectionChange | undefined>;
  setSelected(input: McpSelectionInput): Promise<McpConnectionChange | 'changed' | undefined>;
  checkSaved(
    input: McpConnectionCheckInput,
    signal: AbortSignal,
  ): Promise<McpConnectionCheck | 'changed'>;
  begin(
    server: string,
    redirect: string,
    owner: McpBrowserOwner,
  ): Promise<McpSignIn | 'failed' | 'locked' | undefined>;
  finish(state: string, callback: string, owner: string): Promise<boolean>;
  signOut(server: string): Promise<boolean | 'locked'>;
  reloadTools(server: string, signal: AbortSignal): Promise<McpToolReload | undefined>;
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
  const canManage = localOperatorRequest(request, context.server, context.peer, identity.kind);
  if (url.pathname === base) return json(await control.list(canManage));
  const session = browserAuth?.authenticatedSession(request);
  if (url.pathname === callbackPath) return finish(url, origin, control, request, session?.id);
  if (request.headers.get('origin') !== origin)
    return json({ error: 'Same-origin browser request required' }, 403);
  const body = await readJson(request);
  if (!validIdentity(identity)) return json({ error: 'Browser session expired' }, 401);
  if (managementPaths.has(url.pathname))
    return manage(url.pathname, { canManage, body, control, signal: request.signal });
  const { server } = parseMcpServerInput(body);
  if (url.pathname === `${base}/sign-out`) return signOut(control, server);
  if (url.pathname === `${base}/reload-tools`) return reloadTools(control, server, request.signal);
  const owner =
    session && identity.kind === 'operator'
      ? { id: session.id, watch: identity.watch }
      : { id: crypto.randomUUID() };
  return signIn(control, server, origin, owner, session !== undefined);
}

async function manage(
  path: string,
  {
    canManage,
    body,
    control,
    signal,
  }: {
    canManage: boolean;
    body: unknown;
    control: McpSettingsControl;
    signal: AbortSignal;
  },
) {
  if (!canManage) return json({ error: 'Local operator required' }, 403);
  if (path === `${base}/connection`) return json(control.save(parseMcpConnectionInput(body)));
  const result = await connectionAction(path, control, body, signal);
  if (result === 'changed')
    return json(
      { error: 'The saved connection changed. Refresh status and select it again.' },
      409,
    );
  return result ? json(result) : json({ error: 'Configured MCP server not found' }, 404);
}

function connectionAction(
  path: string,
  control: McpSettingsControl,
  body: unknown,
  signal: AbortSignal,
) {
  if (path === `${base}/enabled`) return control.setEnabled(parseMcpEnabledInput(body));
  if (path === `${base}/selection`) return control.setSelected(parseMcpSelectionInput(body));
  return control.checkSaved(parseMcpConnectionCheckInput(body), signal);
}

async function reloadTools(control: McpSettingsControl, server: string, signal: AbortSignal) {
  const result = await control.reloadTools(server, signal);
  return result ? json(result) : json({ error: 'Active MCP server not found' }, 404);
}

async function signIn(
  control: McpSettingsControl,
  server: string,
  origin: string,
  owner: McpBrowserOwner,
  hasSession: boolean,
) {
  const result = await control.begin(server, origin + callbackPath, owner);
  if (result === undefined) return json({ error: 'Configured OAuth server not found' }, 404);
  if (result === 'locked') return grantLocked();
  if (result === 'failed')
    return json({ error: 'Could not start sign-in. Check the server’s OAuth settings.' }, 502);
  const response = json(result);
  if (!hasSession) {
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
  const ok = owner ? await control.finish(state, origin + callbackPath + url.search, owner) : false;
  const response = new Response(null, {
    status: 303,
    headers: { ...headers, Location: `${page}?signin=${ok ? 'ok' : 'failed'}` },
  });
  if (!session && owner) response.headers.set('Set-Cookie', flowCookie(state, '', 0));
  return response;
}
