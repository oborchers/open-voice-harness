import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpSettings, McpSignIn } from '@ovh/core/contracts';
import { mcpRuntime } from '../../packages/server/src/platform/mcp-runtime';
import { fakeIdp } from '../fixtures/oidc-provider';
import { cleanup, httpPeer, launch, put, stdio, workspace } from './mcp-helpers';

const path = '/v1/settings/mcp';
const publicOrigin = 'https://voice.example.test';
const result = (ok: boolean) => `/settings/mcp?signin=${ok ? 'ok' : 'failed'}`;

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

function fixture(port: { origin?: string; issuer?: string } = {}) {
  const options = workspace(
    port.origin
      ? `[server]
public_url="${port.origin}"
[auth]
mode="oidc"
[auth.oidc]
issuer="${port.issuer}"
client_id="test-client"
allowed_users=[{claim="sub",value="allowed"}]`
      : '',
  );
  const peer = httpPeer({
    oauth: true,
    fallbackResourceMetadata: true,
    ...(port.origin ? { browserCallback: port.origin + path + '/callback' } : {}),
  });
  const marker = join(options.root, 'must-not-start');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
${stdio('chief', marker)}
[servers.linear]
transport="http"
oauth=true
url="${peer.url}"
[servers.broken]
transport="unknown"`,
  );
  const app = launch(options);
  const origin = port.origin ?? new URL(app.url).origin;
  const request = (target: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('host', new URL(origin).host);
    return fetch(new URL(target, app.url), { ...init, headers, redirect: 'manual' });
  };
  return { app, origin, request, peer, marker, options };
}

type Fixture = ReturnType<typeof fixture>;

function write(app: Fixture, action: string, server: string, cookie = '', origin = app.origin) {
  return app.request(`${path}/${action}`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ server }),
  });
}

async function startSignIn(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  const { authorizationUrl } = (await response.json()) as McpSignIn;
  const authorize = new URL(authorizationUrl);
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  const broker = await fetch(authorize, { redirect: 'manual' });
  expect(broker.status).toBe(302);
  const google = await fetch(broker.headers.get('location')!, { redirect: 'manual' });
  const callback = new URL(google.headers.get('location')!);
  expect(callback.href).not.toContain('fixture-access');
  return { cookie, callback: callback.pathname + callback.search };
}

async function data(app: Fixture, cookie = '') {
  const response = await app.request(path, { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  return (await response.json()) as McpSettings;
}

test('loopback status lists configured servers and signs in only with the initiating browser cookie', async () => {
  const app = fixture();
  expect(await data(app)).toMatchObject({
    servers: [
      { name: 'chief', status: 'ok', transport: 'stdio', signedIn: false },
      { name: 'linear', status: 'needs auth', transport: 'http', signedIn: false },
      { name: 'broken', status: 'error', transport: 'unsupported', signedIn: false },
    ],
    configError: false,
  });
  // A configured stdio program starts when the conversation is prepared, not because of this list.
  expect((await write(app, 'sign-in', 'chief')).status).toBe(404);
  expect((await write(app, 'sign-out', 'unknown')).status).toBe(404);
  expect((await write(app, 'sign-in', 'linear', '', '')).status).toBe(403);
  const response = await write(app, 'sign-in', 'linear');
  expect(response.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Lax');
  const flow = await startSignIn(response);
  expect((await app.request(flow.callback)).headers.get('location')).toBe(result(false));
  expect(app.peer.counts.token).toBe(0);
  const headers = { Cookie: flow.cookie! };
  const failed = await app.request(path + '/callback?state=invalid', { headers });
  expect(failed.headers.get('location')).toBe(result(false));
  const signedIn = await app.request(flow.callback, { headers });
  expect(signedIn.headers.get('location')).toBe(result(true));
  expect(signedIn.headers.get('referrer-policy')).toBe('no-referrer');
  expect(readFileSync(join(app.options.home, 'state/oauth/linear.json'), 'utf8')).toContain(
    '"tokens"',
  );
  expect((await app.request(flow.callback, { headers })).headers.get('location')).toBe(
    result(false),
  );
  expect(app.peer.counts.token).toBe(1);
  const settings = await data(app);
  expect(settings.servers[1]).toMatchObject({
    status: 'ok',
    signedIn: true,
  });
  expect(settings.servers[1]!.expiresAt).toBeGreaterThan(Date.now());
  expect(JSON.stringify(settings)).not.toMatch(/fixture-access|fixture-refresh|must-not-start/);
  expect(await app.app.mcp.discover('linear')).toMatchObject({ status: 'ready' });
  expect(await (await write(app, 'sign-out', 'linear')).json()).toEqual({ signedOut: true });
  expect((await data(app)).servers[1]).toMatchObject({ status: 'needs auth', signedIn: false });
  expect(await app.app.mcp.discover('linear')).toMatchObject({ status: 'needs auth' });
});

async function oidcSession(app: Fixture) {
  const start = await app.request('/auth/login?return_to=/settings/mcp');
  expect(start.status).toBe(303);
  const login = start.headers
    .getSetCookie()
    .find((entry) => entry.startsWith('__Host-ovh-login='))!;
  const provider = await fetch(start.headers.get('location')!, { redirect: 'manual' });
  const callback = new URL(provider.headers.get('location')!);
  const finish = await app.request(callback.pathname + callback.search, {
    headers: { Cookie: login.split(';')[0]! },
  });
  expect(finish.status).toBe(303);
  return finish.headers
    .getSetCookie()
    .find((entry) => entry.startsWith('__Host-ovh-session='))!
    .split(';')[0]!;
}

test('public OAuth requires the same signed-in browser session, independent of subject', async () => {
  const idp = fakeIdp();
  cleanup.push(() => {
    void idp.stop();
  });
  const app = fixture({ origin: publicOrigin, issuer: idp.issuer });
  expect((await app.request(path)).status).toBe(401);
  expect((await fetch(new URL(path, app.app.apiUrl))).status).toBe(404);
  const first = await oidcSession(app);
  const second = await oidcSession(app);
  expect(first).not.toBe(second);
  expect((await data(app, first)).canManage).toBe(false);
  for (const [action, body] of [
    ['connection', { server: 'fixture', url: app.peer.url }],
    ['enabled', { server: 'linear', enabled: false }],
    ['selection', { server: 'linear', selected: true, revision: '0'.repeat(64) }],
  ] as const) {
    const reply = await app.request(`${path}/${action}`, {
      method: 'PUT',
      headers: { Cookie: first, Origin: app.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(await reply.json()).toEqual({ error: 'Local operator required' });
    expect(reply.status).toBe(403);
  }
  const grant = await app.request('/v1/settings/capabilities', {
    method: 'PUT',
    headers: { Cookie: first, Origin: app.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tools: { mcp_discover: true, mcp_call: true } }),
  });
  expect(grant.status).toBe(403);
  expect((await write(app, 'sign-in', 'linear', first, 'https://foreign.example')).status).toBe(
    403,
  );
  expect((await write(app, 'sign-in', 'unconfigured', first)).status).toBe(404);
  const flow = await startSignIn(await write(app, 'sign-in', 'linear', first));
  expect(flow.cookie).toBeUndefined();
  expect((await app.request(flow.callback)).status).toBe(401);
  expect(
    (await app.request(flow.callback, { headers: { Cookie: second } })).headers.get('location'),
  ).toBe(result(false));
  expect(app.peer.counts.token).toBe(0);
  expect(
    (await app.request(flow.callback, { headers: { Cookie: first } })).headers.get('location'),
  ).toBe(result(true));
  expect(app.peer.counts.google).toBe(1);
  expect((await data(app, first)).servers[1]).toMatchObject({ status: 'ok', signedIn: true });
  expect((await write(app, 'sign-out', 'linear', second)).status).toBe(200);
  expect((await data(app, first)).servers[1]).toMatchObject({ status: 'needs auth' });

  const pending = await startSignIn(await write(app, 'sign-in', 'linear', first));
  expect(
    (
      await app.request('/auth/logout', {
        method: 'POST',
        headers: { Cookie: first, Origin: app.origin },
      })
    ).status,
  ).toBe(200);
  expect((await app.request(pending.callback, { headers: { Cookie: first } })).status).toBe(401);
  expect(app.peer.counts.token).toBe(1);
});

test('sign-out cancels a pending callback, and failed discovery has a retryable response', async () => {
  const app = fixture();
  const flow = await startSignIn(await write(app, 'sign-in', 'linear'));
  expect((await write(app, 'sign-out', 'linear')).status).toBe(200);
  expect(
    (await app.request(flow.callback, { headers: { Cookie: flow.cookie! } })).headers.get(
      'location',
    ),
  ).toBe(result(false));
  expect(app.peer.counts.token).toBe(0);
  await app.peer.stop();
  expect((await write(app, 'sign-in', 'linear')).status).toBe(502);
});

test.each(['sign-in', 'sign-out'] as const)(
  'browser %s reports a busy grant and allows retry after release',
  async (action) => {
    const app = fixture();
    const runtime = mcpRuntime(app.options.cwd, join(app.options.home, 'state'));
    await runtime.withGrantLock('linear', AbortSignal.timeout(1000), async () => {
      const reply = await write(app, action, 'linear');
      expect(reply.status).toBe(409);
      expect(await reply.text()).toContain('Timed out waiting for the OAuth grant lock');
    });
    expect(app.peer.counts.token).toBe(0);
    expect((await write(app, 'sign-in', 'linear')).status).toBe(200);
  },
  10000,
);

test('browser code exchange still succeeds after waiting on a busy grant', async () => {
  const app = fixture();
  const flow = await startSignIn(await write(app, 'sign-in', 'linear'));
  const runtime = mcpRuntime(app.options.cwd, join(app.options.home, 'state'));
  const held = Promise.withResolvers<void>();
  const lock = runtime.withGrantLock('linear', AbortSignal.timeout(1000), () => {
    held.resolve();
    return Bun.sleep(3500);
  });
  await held.promise;
  const response = await app.request(flow.callback, { headers: { Cookie: flow.cookie! } });
  await lock;
  expect(response.headers.get('location')).toBe(result(true));
  expect(app.peer.counts.token).toBe(1);
}, 12000);
