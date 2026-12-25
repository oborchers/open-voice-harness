import { answerOffers } from '../fixtures/voice-offer';
import { version } from '../../package.json';
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  ClientAccessSettings,
  FileDownloadTicket,
  FileUploadTicket,
  ModelStep,
  TypedMessage,
  WebhookNoticeReceipt,
} from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { fakeIdp } from '../fixtures/oidc-provider';
import { post, rpc } from './mcp-helper';

const origin = 'https://oauth.harness.example';
const resource = origin + '/mcp';
const cloudCallback = 'https://connector.example/callback';
const loopbackCallback = 'http://127.0.0.1:38473/client/callback';
const discovery = '/.well-known/oauth-protected-resource/mcp';
const issuerMetadata = '/.well-known/oauth-authorization-server';
const cleanup: (() => void)[] = [];
const keyName = 'OVH_REMOTE_OAUTH_TEST_KEY';
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
  delete process.env[keyName];
});

function fixture(enabled = true, oauthSettings = '') {
  const idp = fakeIdp();
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-remote-oauth-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  cleanup.push(() => {
    void idp.stop();
    rmSync(cwd, { force: true, recursive: true });
  });
  const state = join(cwd, 'test.sqlite');
  const config = `config_version=1
state_path=${JSON.stringify(state)}
[server]
public_url="${origin}"
[auth]
mode="oidc"
[auth.oidc]
issuer="${idp.issuer}"
client_id="test-client"
allowed_users=[{claim="sub",value="allowed"}]
[auth.remote_oauth]
enabled=${enabled}
encryption_key_env="${keyName}"
redirect_uris=["${cloudCallback}", "http://127.0.0.1/client/callback"]
${oauthSettings}
[profile.agent_jobs]
agents=["worker"]
require_idle_voice=false
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-pool-peer.mjs'), join(cwd, 'agent.log')])}
`;
  function configure(client?: string) {
    const updated = client
      ? config.replace(
          '[profile.agent_jobs]',
          `agent_submit_clients=["${client}"]\n[profile.agent_jobs]`,
        )
      : config;
    writeFileSync(join(home, 'config.toml'), updated);
  }
  configure();
  process.env[keyName] = randomBytes(32).toString('base64url');
  const options = { cwd, home, port: 0 };
  return { idp, options, state, configure };
}
function launch(f: ReturnType<typeof fixture>, ports: Parameters<typeof start>[1] = {}) {
  const runtime = start(f.options, ports);
  cleanup.push(runtime.close);
  const base = runtime.url;
  const request = (path: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('host', new URL(origin).host);
    headers.set('x-forwarded-proto', 'https');
    return fetch(new URL(path, base), { ...init, headers, redirect: 'manual' });
  };
  return { base, runtime, request };
}
type App = ReturnType<typeof launch>;

test('health reports only status and version on the direct browser loopback port', async () => {
  const { base, runtime, request } = launch(fixture());
  const health = await fetch(new URL('/healthz', base));
  expect(health.status).toBe(200);
  expect(health.headers.get('cache-control')).toBe('no-store');
  expect(await health.text()).toBe(`ok ${version}\n`);
  expect((await request('/healthz')).status).toBe(404);
  expect(
    (await fetch(new URL('/healthz', base), { headers: { Host: new URL(origin).host } })).status,
  ).toBe(404);
  expect(
    (await fetch(new URL('/healthz', base), { headers: { 'X-Forwarded-Proto': 'https' } })).status,
  ).toBe(404);
  expect((await fetch(new URL('/healthz', base), { method: 'POST' })).status).toBe(404);
  expect((await fetch(new URL('/healthz', runtime.apiUrl))).status).toBe(404);
});

type Client = { client_id: string; client_secret?: string; client_secret_expires_at?: number };
type Tokens = { access_token: string; refresh_token: string; expires_in: number; scope: string };
const json = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const form = (data: Record<string, string>, headers?: Record<string, string>): RequestInit => ({
  method: 'POST',
  ...(headers ? { headers } : {}),
  body: new URLSearchParams(data),
});
const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });
const mcpAuth = (token: string) => ({ Host: new URL(origin).host, ...authorization(token) });

function register(app: App, redirectUri: string, method = 'none') {
  return app.request(
    '/register',
    json({
      client_name: '<fixture client>',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
    }),
  );
}
async function client(app: App, redirectUri = loopbackCallback, method = 'none'): Promise<Client> {
  const response = await register(app, redirectUri, method);
  expect(response.status).toBe(201);
  return (await response.json()) as Client;
}
const cookie = (response: Response, prefix: string) =>
  response.headers
    .getSetCookie()
    .find((item) => item.startsWith(prefix + '='))!
    .split(';')[0]!;

function authorizationRequest(id: string, redirectUri: string, verifier: string) {
  const parameters = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    scope: 'ovh',
    state: 'test-state',
    resource,
  });
  return '/authorize?' + parameters.toString();
}
async function transaction(app: App, request: string) {
  const start = await app.request(request);
  expect(start.status).toBe(303);
  const flow = cookie(start, '__Host-ovh-oauth');
  expect(start.headers.get('location')).toBe('/oauth/login');
  const login = await app.request('/oauth/login', { headers: { Cookie: flow } });
  expect(login.status).toBe(303);
  const loginCookie = cookie(login, '__Host-ovh-login');
  const provider = await fetch(login.headers.get('location')!, { redirect: 'manual' });
  expect(provider.status).toBe(302);
  return { flow, loginCookie, redirect: new URL(provider.headers.get('location')!) };
}
async function signedIn(app: App, flow: Awaited<ReturnType<typeof transaction>>) {
  const result = await app.request(flow.redirect.pathname + flow.redirect.search, {
    headers: { Cookie: `${flow.flow}; ${flow.loginCookie}` },
  });
  expect(result.status).toBe(303);
  expect(result.headers.get('location')).toBe('/oauth/consent');
  const session = cookie(result, '__Host-ovh-session');
  const cookies = `${flow.flow}; ${session}`;
  const consent = await app.request('/oauth/consent', { headers: { Cookie: cookies } });
  expect(consent.status).toBe(200);
  const html = await consent.text();
  expect(html).toContain('&lt;fixture client&gt;');
  expect(html).toContain('method="post" action="/oauth/consent"');
  expect(html).toContain('name="decision" value="allow"');
  expect(html).toContain('name="decision" value="deny"');
  expect(consent.headers.get('referrer-policy')).toBe('same-origin');
  expect(consent.headers.get('content-security-policy')).toMatch(/form-action 'self' http[^ ;]+;/);
  const confirmation = /name="confirm" value="([^"]+)"/.exec(html)![1]!;
  return { cookies, session, confirmation };
}
async function approve(
  app: App,
  consent: Awaited<ReturnType<typeof signedIn>>,
  decision = 'allow',
) {
  const answer = await app.request(
    '/oauth/consent',
    form(
      { decision, confirm: consent.confirmation },
      {
        Cookie: consent.cookies,
        Origin: origin,
      },
    ),
  );
  expect(answer.status).toBe(303);
  const redirect = new URL(answer.headers.get('location')!);
  expect(redirect.searchParams.get('iss')).toBe(origin + '/');
  expect(redirect.searchParams.get('state')).toBe('test-state');
  return redirect;
}
async function authorize(app: App, registered: Client, redirectUri = loopbackCallback) {
  return (await authorizeOperator(app, registered, redirectUri)).exchange;
}
async function authorizeOperator(app: App, registered: Client, redirectUri = loopbackCallback) {
  const verifier = randomBytes(32).toString('base64url');
  const flow = await transaction(
    app,
    authorizationRequest(registered.client_id, redirectUri, verifier),
  );
  const consent = await signedIn(app, flow);
  const redirect = await approve(app, consent);
  const code = redirect.searchParams.get('code');
  expect(code).toBeTruthy();
  expect(redirect.pathname).toBe(new URL(redirectUri).pathname);
  return {
    session: consent.session,
    exchange: {
      client_id: registered.client_id,
      ...(registered.client_secret ? { client_secret: registered.client_secret } : {}),
      code: code!,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource,
      grant_type: 'authorization_code',
    },
  };
}
async function tokens(response: Response): Promise<Tokens> {
  expect(response.status).toBe(200);
  const issued = (await response.json()) as Tokens;
  expect(issued.access_token).toBeTruthy();
  expect(issued.refresh_token).toBeTruthy();
  expect(issued.scope).toBe('ovh');
  return issued;
}
function rest(app: App, path: string, token: string, body: object) {
  return app.request(path, {
    ...json(body),
    headers: { 'Content-Type': 'application/json', ...authorization(token) },
  });
}
function refresh(c: Client, token: string, target = resource) {
  return form({
    client_id: c.client_id,
    ...(c.client_secret ? { client_secret: c.client_secret } : {}),
    grant_type: 'refresh_token',
    refresh_token: token,
    resource: target,
  });
}

function publicAudioRejected(app: App, token: string): Promise<boolean> {
  const Socket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const url = new URL('/v1/audio', app.base);
  url.protocol = 'ws:';
  return new Promise((resolve) => {
    const socket = new Socket(url.href, {
      protocols: ['ovh.audio.v1'],
      headers: { ...mcpAuth(token), Origin: origin },
    });
    answerOffers(socket);
    socket.onerror = () => resolve(true);
    socket.onopen = () => {
      socket.close();
      resolve(false);
    };
  });
}
test('voice presence is available to agent tokens only on their authorized listeners', async () => {
  const f = fixture();
  const local = createToken(f.options, 'local-agent');
  const app = launch(f);
  const registered = await client(app);
  const { exchange, session } = await authorizeOperator(app, registered);
  const issued = await tokens(await app.request('/token', form(exchange)));
  const path = '/v1/voice/status';
  const localStatus = (token?: string) =>
    fetch(new URL(path, app.runtime.apiUrl), token ? { headers: authorization(token) } : {});
  expect((await localStatus()).status).toBe(401);
  expect((await localStatus(issued.access_token)).status).toBe(401);
  expect(await (await localStatus(local)).json()).toEqual({ active: false, state: 'inactive' });
  expect((await app.request(path)).status).toBe(401);
  expect((await app.request(path, { headers: authorization(local) })).status).toBe(401);
  expect((await app.request(path, { headers: { Cookie: session } })).status).toBe(403);
  expect(
    await (await app.request(path, { headers: authorization(issued.access_token) })).json(),
  ).toEqual({ active: false, state: 'inactive' });
  const remote = mcpAuth(issued.access_token);
  const tools = await rpc(app.base, 'tools/list', {}, false, remote);
  expect(tools.result['tools']).toContainEqual(expect.objectContaining({ name: 'voice_status' }));
  const presence = await rpc(app.base, 'tools/call', { name: 'voice_status' }, false, remote);
  expect(presence.result['structuredContent']).toEqual({ active: false, state: 'inactive' });
  const rejected = await rest(app, '/v1/messages/ask', issued.access_token, {
    question: 'Available?',
    sender: 'Fixture client',
    idempotency_key: 'guarded',
    only_if_active: true,
  });
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({ code: 'voice_inactive' });
  expect(app.runtime.messages.list()).toEqual([]);
});

test('an OAuth client sends and fetches an image and a PDF over the public address', async () => {
  const f = fixture();
  const local = createToken(f.options, 'local-agent');
  const app = launch(f);
  const registered = await client(app);
  const issued = await tokens(await app.request('/token', form(await authorize(app, registered))));
  const conversation = app.runtime.store.session(
    app.runtime.messages.ports.sessionId,
  ).conversationId;
  const remote = mcpAuth(issued.access_token);
  const classic = async (name: string, args: object) => {
    const response = await app.request('/mcp', {
      ...json({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...authorization(issued.access_token),
      },
    });
    return ((await response.json()) as { result: { structuredContent: unknown } }).result
      .structuredContent;
  };
  const july = async (name: string, args: object) =>
    (await rpc(app.base, 'tools/call', { name, arguments: args }, false, remote)).result[
      'structuredContent'
    ];
  const restUpload = async (input: object) =>
    (await rest(app, '/v1/files', issued.access_token, input)).json() as Promise<unknown>;
  const restDownload = async (file: string) =>
    (
      await app.request(`/v1/files/${file}?conversation_id=${conversation}`, {
        headers: authorization(issued.access_token),
      })
    ).json() as Promise<unknown>;
  /** The public address as the proxy forwards it to the browser listener. */
  const through = (url: string, init?: RequestInit) => {
    expect(url.startsWith(`${origin}/v1/file-transfers/`)).toBe(true);
    return app.request(new URL(url).pathname, init);
  };
  const image = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(1500)]);
  const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(700)]);
  for (const [upload, download] of [
    [
      (input: object) => july('file_upload', input),
      (file: string) => july('file_download', { conversation_id: conversation, file_id: file }),
    ],
    [
      (input: object) => classic('file_upload', input),
      (file: string) => classic('file_download', { conversation_id: conversation, file_id: file }),
    ],
    [restUpload, restDownload],
  ] as const)
    for (const [bytes, type] of [
      [image, 'image/png'],
      [pdf, 'application/pdf'],
    ] as const) {
      const made = (await upload({
        conversation_id: conversation,
        name: 'file',
        media_type: type,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })) as FileUploadTicket;
      const sent = await through(made.upload_url!, { method: 'POST', body: bytes });
      expect(sent.status).toBe(200);
      const found = (await download(made.file_id)) as FileDownloadTicket;
      expect(found.sender).toBe('<fixture client>');
      const got = await through(found.download_url);
      expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
    }
  // The local API listener keeps local callers on loopback, with their own token.
  const nearby = await fetch(new URL(`/v1/files`, app.runtime.apiUrl), {
    ...json({
      conversation_id: conversation,
      name: 'file',
      media_type: 'application/pdf',
      size: pdf.length,
      sha256: createHash('sha256').update(pdf).digest('hex'),
    }),
    headers: { 'Content-Type': 'application/json', ...authorization(local) },
  });
  const { upload_url: loopback } = (await nearby.json()) as FileUploadTicket;
  expect(loopback!.startsWith(`${app.runtime.apiUrl}v1/file-transfers/`)).toBe(true);
  expect((await fetch(loopback!, { method: 'POST', body: pdf })).status).toBe(200);
});

test('a remote OAuth client controls the running call over MCP and REST', async () => {
  const f = fixture();
  const app = launch(f);
  const remote = await client(app);
  const { exchange, session } = await authorizeOperator(app, remote);
  const issued = await tokens(await app.request('/token', form(exchange)));
  const control = async (action: string, token = issued.access_token) => {
    const response = await rest(app, '/v1/call/control', token, { action });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const tool = (action: string, token = issued.access_token) =>
    rpc(
      app.base,
      'tools/call',
      { name: 'call_control', arguments: { action } },
      false,
      mcpAuth(token),
    );
  expect(await control('hang_up')).toEqual({ status: 200, body: { accepted: false } });
  expect((await control('hang_up', 'invalid')).status).toBe(401);
  expect(
    (
      await post(
        app.base,
        'tools/call',
        { name: 'call_control', arguments: { action: 'hang_up' } },
        false,
        mcpAuth('invalid'),
      )
    ).status,
  ).toBe(401);
  expect(
    JSON.stringify(
      (await rpc(app.base, 'tools/list', {}, false, mcpAuth(issued.access_token))).result,
    ),
  ).toContain('call_control');

  const Socket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const url = new URL('/v1/audio', app.base);
  url.protocol = 'ws:';
  const socket = new Socket(url.href, {
    protocols: ['ovh.audio.v1'],
    headers: {
      Host: new URL(origin).host,
      Origin: origin,
      Cookie: session,
      'x-forwarded-proto': 'https',
    },
  });
  answerOffers(socket);
  cleanup.push(() => socket.close());
  const received: { type: string; action?: string; reason?: string }[] = [];
  const ready = Promise.withResolvers<void>();
  const hungUp = Promise.withResolvers<void>();
  socket.onmessage = ({ data }) => {
    if (typeof data !== 'string') return;
    const message = JSON.parse(data) as (typeof received)[number];
    received.push(message);
    if (message.type === 'ready') ready.resolve();
    if (message.reason === 'call_ended') hungUp.resolve();
  };
  socket.onopen = () =>
    socket.send(
      JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }),
    );
  await ready.promise;
  expect(await control('microphone_off')).toEqual({ status: 200, body: { accepted: true } });
  expect((await tool('sound_off')).result['structuredContent']).toEqual({ accepted: true });
  expect((await control('microphone_on')).status).toBe(400);
  expect((await tool('microphone_on')).error).toBeDefined();
  expect((await tool('hang_up')).result['structuredContent']).toEqual({ accepted: true });
  await hungUp.promise;
  expect(received.filter(({ type }) => type === 'key')).toEqual([
    { type: 'key', action: 'microphone_off' },
    { type: 'key', action: 'sound_off' },
  ]);
  expect(await control('hang_up')).toEqual({ status: 200, body: { accepted: false } });
});

test('disabled OAuth hides discovery, authorization and both public APIs', async () => {
  const f = fixture(false);
  delete process.env[keyName];
  const local = createToken(f.options, 'local-agent');
  const app = launch(f);
  for (const [path, method] of [
    [discovery, 'GET'],
    [issuerMetadata, 'GET'],
    ['/authorize', 'GET'],
    ['/register', 'POST'],
    ['/token', 'POST'],
    ['/revoke', 'POST'],
    ['/oauth/login', 'GET'],
    ['/oauth/consent', 'GET'],
    ['/mcp', 'POST'],
    ['/v1/messages/notify', 'POST'],
    ['/v1/webhooks/notify', 'POST'],
  ] as const) {
    expect((await app.request(path, { method, headers: authorization(local) })).status).toBe(404);
  }
  expect(
    (await post(app.runtime.apiUrl!, 'server/discover', {}, true, authorization(local))).status,
  ).toBe(200);
});

test('a remote webhook uses the OAuth registration and keeps its receipt after token refresh', async () => {
  const f = fixture();
  const local = createToken(f.options, 'local-agent');
  const app = launch(f);
  const registered = await client(app);
  const { exchange, session } = await authorizeOperator(app, registered);
  const issued = await tokens(await app.request('/token', form(exchange)));
  const path = '/v1/webhooks/notify';
  const event = { event_id: 'analysis-1', text: 'Analysis finished.' };
  expect((await app.request(path, json(event))).status).toBe(401);
  expect((await app.request(path, { ...json(event), headers: { Cookie: session } })).status).toBe(
    403,
  );
  expect((await rest(app, path, local, event)).status).toBe(401);
  const destination = app.runtime.messages.ports.sessionId;
  const principal = 'oauth:' + registered.client_id;
  const accepted = await rest(app, path, issued.access_token, event);
  expect(accepted.status).toBe(200);
  const receipt = (await accepted.json()) as WebhookNoticeReceipt;
  const { details } = app.runtime.messages.get(receipt.message_id);
  expect(details).toMatchObject({ principal, sender: '<fixture client>', standalone: true });
  expect(details.sourceRef).toMatch(/^source_/);
  const rotated = await tokens(
    await app.request('/token', refresh(registered, issued.refresh_token)),
  );
  expect((await rest(app, path, issued.access_token, event)).status).toBe(401);
  const retry = await rest(app, path, rotated.access_token, event);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(receipt);
  expect(app.runtime.store.messages(destination)).toHaveLength(1);
});

test('only the signed-in browser operator can cancel a running text response', async () => {
  const f = fixture();
  const localToken = createToken(f.options, 'local-agent', true);
  const started = Promise.withResolvers<AbortSignal>();
  const blocked = Promise.withResolvers<ModelStep>();
  const app = launch(f, {
    textModel: {
      turn(_input, signal) {
        started.resolve(signal);
        return blocked.promise;
      },
    },
  });
  const { session, exchange } = await authorizeOperator(app, await client(app));
  const issued = await tokens(await app.request('/token', form(exchange)));
  const operator = { Cookie: session, Origin: origin, 'Sec-Fetch-Site': 'same-origin' };
  const conversations = await app.request('/v1/conversations', { headers: operator });
  expect(conversations.status).toBe(200);
  const { selectedId } = (await conversations.json()) as { selectedId: string };
  const messages = `/v1/conversations/${selectedId}/messages`;
  const submitted = await app.request(messages, {
    ...json({ text: 'Start a text response' }),
    headers: {
      ...operator,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'blocked-text-response',
    },
  });
  expect(submitted.status).toBe(200);
  const { id } = (await submitted.json()) as TypedMessage;
  const signal = await started.promise;
  const cancel = `${messages}/${id}/cancel`;
  for (const token of [localToken, issued.access_token]) {
    expect(
      (
        await app.request(cancel, {
          method: 'POST',
          headers: { ...authorization(token), Origin: origin },
        })
      ).status,
    ).toBe(401);
  }
  expect((await app.request(cancel, { method: 'POST', headers: { Cookie: session } })).status).toBe(
    403,
  );
  expect(app.runtime.apiUrl).toBeDefined();
  for (const headers of [{ Cookie: session }, authorization(localToken)]) {
    const response = await fetch(new URL(cancel, app.runtime.apiUrl), { method: 'POST', headers });
    expect(response.status).toBe(404);
  }
  expect(signal.aborted).toBe(false);
  expect(app.runtime.store.typed.get(id)?.state).toBe('running');

  const response = await app.request(cancel, { method: 'POST', headers: operator });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id, state: 'interrupted' });
  expect(signal.aborted).toBe(true);
  blocked.resolve({ text: 'Late answer', finish: 'stop', toolCalls: [] });
  const message = await app.request(`${messages}/${id}`, { headers: operator });
  expect(await message.json()).toMatchObject({ id, state: 'interrupted' });
});

test('agent and OAuth client tokens cannot change an MCP server sign-in', async () => {
  const f = fixture();
  const local = createToken(f.options, 'local-agent', true);
  const app = launch(f);
  const exchange = await authorize(app, await client(app));
  const { access_token } = await tokens(await app.request('/token', form(exchange)));
  const contentType = { 'Content-Type': 'application/json' };
  const input = { method: 'POST', body: JSON.stringify({ server: 'fixture' }) };
  for (const action of ['sign-in', 'sign-out']) {
    const path = `/v1/settings/mcp/${action}`;
    for (const token of [local, access_token]) {
      const request = await app.request(path, {
        ...input,
        headers: { ...contentType, ...authorization(token), Origin: origin },
      });
      expect(request.status).toBe(401);
    }
    const request = await fetch(new URL(path, app.runtime.apiUrl), {
      ...input,
      headers: { ...contentType, ...authorization(local) },
    });
    expect(request.status).toBe(404);
  }
});

test('one OAuth access token reaches MCP and REST through discovery, registration, OIDC, consent and PKCE', async () => {
  const f = fixture();
  const local = createToken(f.options, 'local-agent');
  const app = launch(f);
  const denied = await post(app.base, 'server/discover', {}, true, { Host: new URL(origin).host });
  expect(denied.status).toBe(401);
  expect(denied.headers.get('www-authenticate')).toContain(
    `resource_metadata="${origin}${discovery}"`,
  );
  expect(await (await app.request(discovery)).json()).toMatchObject({
    resource,
    authorization_servers: [origin + '/'],
    scopes_supported: ['ovh'],
  });
  expect(await (await app.request(issuerMetadata)).json()).toMatchObject({
    issuer: origin + '/',
    registration_endpoint: origin + '/register',
    authorization_endpoint: origin + '/authorize',
    token_endpoint: origin + '/token',
    revocation_endpoint: origin + '/revoke',
    authorization_response_iss_parameter_supported: true,
    code_challenge_methods_supported: ['S256'],
  });
  const primary = await client(app);
  const { exchange, session } = await authorizeOperator(app, primary);
  for (const path of ['/v1/messages/notify', '/mcp', '/v1/agents/status']) {
    const operator = await app.request(path, {
      method: 'POST',
      headers: { Cookie: session, Origin: origin },
    });
    expect(operator.status).toBe(403);
  }
  for (const invalid of [
    { ...exchange, code_verifier: '' },
    { ...exchange, code_verifier: randomBytes(32).toString('base64url') },
    { ...exchange, redirect_uri: loopbackCallback.replace('38473', '38474') },
    { ...exchange, resource: origin + '/other' },
  ])
    expect((await app.request('/token', form(invalid))).status).toBe(400);
  const issued = await tokens(await app.request('/token', form(exchange)));
  expect(issued.expires_in).toBeLessThanOrEqual(300);
  expect(await publicAudioRejected(app, local)).toBe(true);
  expect((await post(app.base, 'server/discover', {}, true, mcpAuth(local))).status).toBe(401);
  expect(
    (
      await post(
        app.runtime.apiUrl!,
        'server/discover',
        {},
        true,
        authorization(issued.access_token),
      )
    ).status,
  ).toBe(401);
  for (const path of [
    '/v1/session',
    '/v1/events',
    '/v1/settings/approvals',
    '/v1/settings/effective',
    '/settings/secrets',
  ])
    expect(
      (
        await app.request(path, {
          headers: { ...authorization(issued.access_token), Origin: origin },
        })
      ).status,
    ).toBe(401);
  for (const path of ['/v1/config/effective', '/v1/openapi.json', '/mcp/private'])
    expect((await app.request(path, { headers: authorization(issued.access_token) })).status).toBe(
      404,
    );
  expect((await rest(app, '/v1/agents/events', issued.access_token, {})).status).toBe(404);
  expect((await rest(app, '/v1/agents/submit', issued.access_token, {})).status).toBe(403);
  const remote = mcpAuth(issued.access_token);
  const tools = await rpc(app.base, 'tools/list', {}, false, remote);
  expect(tools.result['tools']).toBeArray();
  expect(JSON.stringify(tools.result)).not.toContain('agent_submit');
  expect(
    (await rpc(app.base, 'tools/call', { name: 'agent_submit' }, false, remote)).error?.code,
  ).toBe(-32003);
  const question = {
    question: 'Which branch?',
    sender: 'Fixture client',
    idempotency_key: 'remote-ask',
    wait_seconds: 0,
  };
  const message = await rest(app, '/v1/messages/ask', issued.access_token, question);
  expect(message.status).toBe(200);
  const {
    message: { id },
  } = (await message.json()) as { message: { id: string } };
  expect((await rpc(app.base, 'tasks/get', { taskId: id }, true, remote)).result).toMatchObject({
    taskId: id,
  });
  const other = await client(app, cloudCallback, 'client_secret_post');
  const otherExchange = await authorize(app, other, cloudCallback);
  const withoutSecret = { ...otherExchange };
  delete withoutSecret.client_secret;
  expect((await app.request('/token', form(withoutSecret))).status).toBe(400);
  const foreign = await tokens(await app.request('/token', form(otherExchange)));
  expect(
    (await rest(app, '/v1/messages/get', foreign.access_token, { message_id: id })).status,
  ).toBe(400);
  expect(
    (await rpc(app.base, 'tasks/get', { taskId: id }, true, mcpAuth(foreign.access_token))).error,
  ).toBeDefined();
  const otherMessage = await rest(app, '/v1/messages/ask', foreign.access_token, {
    question: 'Which client?',
    sender: 'Fixture client',
    idempotency_key: 'remote-ask',
  });
  expect(otherMessage.status).toBe(200);
  const otherId = ((await otherMessage.json()) as { message: { id: string } }).message.id;
  expect(otherId).not.toBe(id);
  expect(
    (await rest(app, '/v1/messages/get', issued.access_token, { message_id: otherId })).status,
  ).toBe(400);
  expect(
    (await rest(app, '/v1/messages/get', foreign.access_token, { message_id: otherId })).status,
  ).toBe(200);
  const foreignStream = await post(
    app.base,
    'subscriptions/listen',
    { notifications: { taskIds: [id] } },
    true,
    mcpAuth(foreign.access_token),
  );
  expect(await foreignStream.text()).toContain('"error"');

  expect(
    (await app.request('/token', refresh(primary, issued.refresh_token, origin + '/other'))).status,
  ).toBe(400);
  const replacedStream = await post(
    app.base,
    'subscriptions/listen',
    { notifications: { taskIds: [id] } },
    true,
    remote,
  );
  const replacedReader = replacedStream.body!.getReader();
  expect(new TextDecoder().decode((await replacedReader.read()).value)).toContain('acknowledged');
  const rotated = await tokens(await app.request('/token', refresh(primary, issued.refresh_token)));
  expect(rotated.refresh_token).not.toBe(issued.refresh_token);
  const notice = { text: 'Ready', priority: 'silent', sender: question.sender };
  expect((await rest(app, '/v1/messages/notify', rotated.access_token, notice)).status).toBe(200);
  expect(
    (await rest(app, '/v1/messages/get', rotated.access_token, { message_id: id })).status,
  ).toBe(200);
  expect((await replacedReader.read()).done).toBe(true);
  expect((await post(app.base, 'server/discover', {}, true, remote)).status).toBe(401);
  expect(
    (await post(app.base, 'server/discover', {}, true, mcpAuth(foreign.access_token))).status,
  ).toBe(200);
  const stream = await post(
    app.base,
    'subscriptions/listen',
    { notifications: { taskIds: [id] } },
    true,
    mcpAuth(rotated.access_token),
  );
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain(
    'subscriptions/acknowledged',
  );
  expect((await app.request('/token', refresh(primary, issued.refresh_token))).status).toBe(400);
  expect((await reader.read()).done).toBe(true);
  expect(
    (await post(app.base, 'server/discover', {}, true, mcpAuth(rotated.access_token))).status,
  ).toBe(401);
  expect((await app.request('/token', refresh(primary, rotated.refresh_token))).status).toBe(400);
});

test('callback rules and the bound browser session gate consent', async () => {
  const f = fixture();
  const app = launch(f);
  for (const invalid of [
    'https://foreign.example/callback',
    'https://connector.example/callback/other',
    'http://127.0.0.1/other',
    'http://localhost/client/callback',
  ])
    expect((await register(app, invalid)).status).toBe(400);
  const registered = await client(app);
  const verifier = randomBytes(32).toString('base64url');
  for (const target of [
    'http://127.0.0.1:38473/client/callback#unexpected',
    'http://fixture@127.0.0.1:38473/client/callback',
    'http://127.0.0.1:38473/client/callback?other=yes',
  ]) {
    const invalid = await app.request(authorizationRequest(registered.client_id, target, verifier));
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('location')).toBeNull();
  }
  const parameters = authorizationRequest(registered.client_id, loopbackCallback, verifier);
  const badResource = new URL(parameters, origin);
  badResource.searchParams.set('resource', origin + '/different');
  const rejected = await app.request(badResource.pathname + badResource.search);
  expect(new URL(rejected.headers.get('location')!).searchParams.get('error')).toBe(
    'invalid_target',
  );
  const wrongState = await transaction(app, parameters);
  wrongState.redirect.searchParams.set('state', 'foreign');
  expect(
    (
      await app.request(wrongState.redirect.pathname + wrongState.redirect.search, {
        headers: { Cookie: `${wrongState.flow}; ${wrongState.loginCookie}` },
      })
    ).status,
  ).toBe(403);
  const unrelated = await signedIn(app, await transaction(app, parameters));
  const flow = await transaction(app, parameters);
  expect(
    (
      await app.request('/oauth/consent', {
        headers: { Cookie: `${flow.flow}; ${unrelated.session}` },
      })
    ).status,
  ).toBe(403);
  const consent = await signedIn(app, flow);
  for (const headers of [
    { Cookie: `${flow.flow}; ${unrelated.session}`, Origin: origin },
    { Cookie: consent.cookies, Origin: 'https://foreign.example' },
  ])
    expect(
      (
        await app.request(
          '/oauth/consent',
          form({ decision: 'allow', confirm: consent.confirmation }, headers),
        )
      ).status,
    ).toBe(403);
  expect((await approve(app, consent, 'deny')).searchParams.get('error')).toBe('access_denied');
  expect(
    (
      await app.request(
        '/oauth/consent',
        form(
          { decision: 'allow', confirm: consent.confirmation },
          {
            Cookie: consent.cookies,
            Origin: origin,
          },
        ),
      )
    ).status,
  ).toBe(403);
});

test('encrypted grants survive restart, can be approved for agent submission, and revoke atomically', async () => {
  const f = fixture();
  let app = launch(f);
  const registered = await client(app, cloudCallback, 'client_secret_post');
  const { session, exchange } = await authorizeOperator(app, registered, cloudCallback);
  const inventory = () =>
    app.request('/v1/settings/client-access', { headers: { Cookie: session } });
  expect((await app.request('/v1/settings/client-access')).status).toBe(401);
  expect(((await (await inventory()).json()) as ClientAccessSettings).oauth).toEqual([]);
  const first = await tokens(await app.request('/token', form(exchange)));
  app.runtime.close();
  f.configure(registered.client_id);
  const key = process.env[keyName]!;
  process.env[keyName] = randomBytes(32).toString('base64url');
  expect(() => start(f.options)).toThrow('does not match');
  delete process.env[keyName];
  expect(() => start(f.options)).toThrow('32-byte');
  process.env[keyName] = key;
  app = launch(f);
  const access = await inventory();
  expect(access.headers.get('cache-control')).toBe('no-store');
  const summary = await access.text();
  for (const secret of [registered.client_secret, first.access_token, first.refresh_token])
    expect(summary).not.toContain(secret);
  expect(JSON.parse(summary) as ClientAccessSettings).toEqual({
    authMode: 'oidc',
    editable: false,
    issued: [],
    oauth: [{ id: registered.client_id, name: '<fixture client>', submit: true }],
  });
  expect(
    (
      await app.request('/v1/settings/client-access', {
        headers: authorization(first.access_token),
      })
    ).status,
  ).toBe(401);
  const change = await app.request('/v1/settings/coding-agents', {
    ...json({ action: 'revoke', id: registered.client_id }),
    headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json' },
  });
  expect(change.status).toBe(403);
  const headers = mcpAuth(first.access_token);
  const toolList = await rpc(app.base, 'tools/list', {}, false, headers);
  expect(JSON.stringify(toolList.result)).toContain('agent_submit');
  const submit = await rest(app, '/v1/agents/submit', first.access_token, {
    agent: 'worker',
    prompt: 'Check the fixture',
    idempotency_key: 'test-submit',
  });
  expect(submit.status).toBe(200);
  const { taskId } = (await submit.json()) as { taskId: string };
  const second = await client(app);
  const unrelated = await tokens(await app.request('/token', form(await authorize(app, second))));
  expect(
    (await rest(app, '/v1/agents/status', unrelated.access_token, { task_id: taskId })).status,
  ).toBe(404);
  const forbiddenStream = await post(
    app.base,
    'subscriptions/listen',
    { notifications: { taskIds: [taskId] } },
    true,
    mcpAuth(unrelated.access_token),
  );
  expect(await forbiddenStream.text()).toContain('"error"');
  const next = await tokens(await app.request('/token', refresh(registered, first.refresh_token)));
  expect(
    (await rest(app, '/v1/agents/status', next.access_token, { task_id: taskId })).status,
  ).toBe(200);
  const revoked = await app.request(
    '/revoke',
    form({
      client_id: registered.client_id,
      client_secret: registered.client_secret!,
      token: next.refresh_token,
    }),
  );
  expect(revoked.status).toBe(200);
  expect(((await (await inventory()).json()) as ClientAccessSettings).oauth).toEqual([
    { id: second.client_id, name: '<fixture client>', submit: false },
  ]);
  expect(
    (await rest(app, '/v1/agents/status', next.access_token, { task_id: taskId })).status,
  ).toBe(401);

  const concurrent = await Promise.all([
    app.request('/token', refresh(second, unrelated.refresh_token)),
    app.request('/token', refresh(second, unrelated.refresh_token)),
  ]);
  expect(concurrent.map((r) => r.status).sort()).toEqual([200, 400]);
  const successor = await tokens(concurrent.find((r) => r.ok)!);
  expect(
    (await post(app.base, 'server/discover', {}, true, mcpAuth(successor.access_token))).status,
  ).toBe(401);
  const db = new Database(f.state, { readonly: true });
  try {
    const saved = JSON.stringify(db.query('SELECT sealed FROM oauth_clients').all());
    expect(saved).not.toContain(registered.client_secret!);
    expect(saved).not.toContain(cloudCallback);
    expect(JSON.stringify(db.query('SELECT * FROM oauth_tokens').all())).not.toContain(
      first.access_token,
    );
  } finally {
    db.close();
  }
});

test('unused registrations expire, pending registration capacity recovers, and expired tokens fail', async () => {
  const f = fixture(true, 'register_per_minute=0');
  const app = launch(f);
  const old = await client(app);
  const grant = await tokens(await app.request('/token', form(await authorize(app, old))));
  const pending = await client(app);
  const database = new Database(f.state);
  try {
    const { remaining } = database
      .query('SELECT expires-unixepoch() AS remaining FROM oauth_clients WHERE id=?')
      .get(pending.client_id) as { remaining: number };
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(300);

    database.query('UPDATE oauth_clients SET expires=? WHERE id=?').run(1, pending.client_id);
    const expired = authorizationRequest(
      pending.client_id,
      loopbackCallback,
      randomBytes(32).toString('base64url'),
    );
    expect((await app.request(expired)).status).toBe(400);
    database.query("UPDATE oauth_tokens SET expires=? WHERE kind='access'").run(1);
    expect(
      (await post(app.base, 'server/discover', {}, true, mcpAuth(grant.access_token))).status,
    ).toBe(401);
    const renewed = await tokens(await app.request('/token', refresh(old, grant.refresh_token)));
    expect(
      (await post(app.base, 'server/discover', {}, true, mcpAuth(renewed.access_token))).status,
    ).toBe(200);
    database.query('UPDATE oauth_families SET expires=?').run(1);
    expect((await app.request('/token', refresh(old, renewed.refresh_token))).status).toBe(400);
    for (let count = 0; count < 64; count++)
      expect((await register(app, loopbackCallback)).status).toBe(201);
    const full = await register(app, loopbackCallback);
    expect(await full.json()).toHaveProperty('error', 'temporarily_unavailable');
    database.query('UPDATE oauth_clients SET expires=? WHERE confirmed=0').run(1);
    expect((await register(app, loopbackCallback)).status).toBe(201);
    expect(
      (
        await app.request(
          authorizationRequest(
            old.client_id,
            loopbackCallback,
            randomBytes(32).toString('base64url'),
          ),
        )
      ).status,
    ).toBe(303);
  } finally {
    database.close();
  }
});

test('dynamic registration supports SDK defaults and rejects unsupported protocol choices', async () => {
  const f = fixture();
  const app = launch(f);
  for (const metadata of [
    { token_endpoint_auth_method: 'private_key_jwt' },
    { grant_types: ['client_credentials'] },
    { grant_types: ['authorization_code', 'client_credentials'] },
    { response_types: ['token'] },
    { response_types: ['code', 'token'] },
    { scope: 'different' },
    { redirect_uris: [] },
  ]) {
    const invalid = await app.request(
      '/register',
      json({ redirect_uris: [cloudCallback], ...metadata }),
    );
    expect(invalid.status).toBe(400);
  }
  expect(
    (
      await app.request('/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{',
      })
    ).status,
  ).toBe(400);
  const c = await app.request('/register', json({ redirect_uris: [cloudCallback] }));
  expect(c.status).toBe(201);
  const { client_id, client_secret } = (await c.json()) as Required<Client>;
  expect(client_secret).toBeTruthy();
  const verifier = randomBytes(32).toString('base64url');
  const standard = new URL(authorizationRequest(client_id, cloudCallback, verifier), origin);
  for (const invalid of [
    { code_challenge: 'short' },
    { scope: 'different' },
    { code_challenge_method: 'plain' },
  ]) {
    const url = new URL(standard);
    for (const [field, value] of Object.entries(invalid)) url.searchParams.set(field, value);
    const rejected = await app.request(url.pathname + url.search);
    const callback = new URL(rejected.headers.get('location')!);
    expect(callback.searchParams.get('iss')).toBe(origin + '/');
    expect(callback.searchParams.get('state')).toBe('test-state');
    expect(callback.searchParams.get('error')).toBeTruthy();
  }
  for (const field of ['state', 'scope', 'resource']) standard.searchParams.delete(field);
  const tx = await transaction(app, standard.pathname + standard.search);
  const result = await app.request(tx.redirect.pathname + tx.redirect.search, {
    headers: { Cookie: `${tx.flow}; ${tx.loginCookie}` },
  });
  const session = cookie(result, '__Host-ovh-session');
  const cookies = `${tx.flow}; ${session}`;
  const consent = await app.request('/oauth/consent', { headers: { Cookie: cookies } });
  const html = await consent.text();
  expect(html).toContain(client_id);
  const confirm = /name="confirm" value="([^"]+)"/.exec(html)![1]!;
  const headers = { Cookie: cookies, Origin: origin };
  for (const invalid of [{ ...headers, 'Content-Type': 'text/plain' }, headers])
    expect(
      (
        await app.request(
          '/oauth/consent',
          form({ decision: 'allow', confirm: 'incorrect' }, invalid),
        )
      ).status,
    ).toBe(403);
  const accepted = await app.request(
    '/oauth/consent',
    form({ decision: 'allow', confirm }, headers),
  );
  expect(accepted.status).toBe(303);
  const callback = new URL(accepted.headers.get('location')!);
  expect(callback.searchParams.has('state')).toBe(false);
  const token = await app.request(
    '/token',
    form({
      client_id,
      client_secret,
      grant_type: 'authorization_code',
      code: callback.searchParams.get('code')!,
      redirect_uri: cloudCallback,
      code_verifier: verifier,
    }),
  );
  expect(token.status).toBe(200);
  expect(await token.json()).not.toHaveProperty('refresh_token');
});

test('a verified authorization code replay revokes every token issued for the code', async () => {
  const app = launch(fixture());
  const registered = await client(app);
  const grant = await authorize(app, registered);
  const exchanges = await Promise.all([
    app.request('/token', form(grant)),
    app.request('/token', form(grant)),
  ]);
  expect(exchanges.map((result) => result.status).sort()).toEqual([200, 400]);
  const issued = await tokens(exchanges.find((result) => result.ok)!);
  const refused = exchanges.find((result) => !result.ok)!;
  expect(await refused.json()).toHaveProperty('error', 'invalid_grant');
  expect(
    (await post(app.base, 'server/discover', {}, true, mcpAuth(issued.access_token))).status,
  ).toBe(401);
  expect((await app.request('/token', refresh(registered, issued.refresh_token))).status).toBe(400);
});

test('enabling remote OAuth requires the dedicated local API port and a public HTTPS origin', () => {
  const f = fixture();
  const path = join(f.options.home, 'config.toml');
  const config = readFileSync(path, 'utf8');
  writeFileSync(path, config.replace('[server]', '[server]\napi_scope="loopback"'));
  expect(() => start(f.options)).toThrow('separate local API port');
  writeFileSync(path, config.replace(`public_url="${origin}"`, ''));
  expect(() => start(f.options)).toThrow('HTTPS public_url');
});

test('OAuth startup removes abandoned socket directories and keeps live owners', () => {
  const orphan = mkdtempSync('/tmp/ovh-oauth-2147483647-');
  const active = mkdtempSync(`/tmp/ovh-oauth-${process.pid}-`);
  cleanup.push(() => {
    rmSync(orphan, { force: true, recursive: true });
    rmSync(active, { force: true, recursive: true });
  });
  const app = launch(fixture());
  expect(existsSync(orphan)).toBe(false);
  expect(existsSync(active)).toBe(true);
  app.runtime.close();
});

test('the setup status is visible to an authenticated browser only and public setup writes are forbidden', async () => {
  const f = fixture();
  const token = createToken(f.options, 'setup-agent');
  const modelCalls = spyOnSetup();
  const app = launch(f, { liveModelGet: modelCalls.get });
  const grant = await authorizeOperator(app, await client(app));
  const oauthToken = (await tokens(await app.request('/token', form(grant.exchange)))).access_token;
  const operator = { Cookie: grant.session };
  const path = '/v1/setup';
  const visible = await app.request(path, { headers: operator });
  expect(visible.status).toBe(200);
  expect(await visible.json()).toEqual({ status: 'ready', preloadVoiceDetector: true });
  for (const method of ['GET', 'POST']) {
    const body =
      method === 'POST'
        ? JSON.stringify({ provider: 'gpt-live', key: 'synthetic-setup-key' })
        : undefined;
    const init = { method, ...(body ? { body } : {}) };
    for (const identity of [authorization(token), authorization(oauthToken), {}]) {
      const response = await app.request(path, {
        ...init,
        headers: { ...identity, 'Content-Type': 'application/json' },
      });
      expect([401, 404]).toContain(response.status);
    }
    const agent = await fetch(new URL(path, app.runtime.apiUrl), {
      ...init,
      headers: authorization(token),
    });
    expect(agent.status).toBe(404);
  }
  expect(
    (
      await app.request(path, {
        ...json({ provider: 'gpt-live', key: 'synthetic-setup-key' }),
        headers: { ...operator, Origin: origin, 'Content-Type': 'application/json' },
      })
    ).status,
  ).toBe(404);
  expect(modelCalls.calls).toEqual([]);
});

function spyOnSetup() {
  const calls: string[] = [];
  return {
    calls,
    get: (url: string) => {
      calls.push(url);
      return Promise.reject(new Error('Unexpected public model list request'));
    },
  };
}

test('OAuth applies independent limits to authorize, register, token and revoke', async () => {
  const app = launch(
    fixture(
      true,
      `
authorize_per_minute=1
register_per_minute=1
token_per_minute=1
revoke_per_minute=1
`,
    ),
  );
  const pending = await client(app);
  const authorization = authorizationRequest(
    pending.client_id,
    loopbackCallback,
    randomBytes(32).toString('base64url'),
  );
  const first = [
    register(app, loopbackCallback),
    app.request(authorization),
    app.request('/token', form({})),
    app.request('/revoke', form({})),
  ];
  expect((await Promise.all(first)).map((response) => response.status)).toEqual([
    429, 303, 400, 400,
  ]);
  for (const response of await Promise.all([
    app.request(authorization, { headers: { 'X-Forwarded-For': '192.0.2.1' } }),
    app.request('/token', form({})),
    app.request('/revoke', form({})),
  ])) {
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toHaveProperty('error', 'too_many_requests');
  }
  expect((await app.request(issuerMetadata)).status).toBe(200);
});

test('registration limits and unused lifetime are configurable', async () => {
  const f = fixture(true, 'pending_client_limit=1\npending_client_seconds=60');
  const app = launch(f);
  const pending = await client(app);
  const full = await register(app, loopbackCallback);
  expect(await full.json()).toHaveProperty('error', 'temporarily_unavailable');
  const database = new Database(f.state);
  try {
    const { remaining } = database
      .query('SELECT expires-unixepoch() AS remaining FROM oauth_clients WHERE id=?')
      .get(pending.client_id) as { remaining: number };
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThanOrEqual(60);
    database.query('UPDATE oauth_clients SET expires=? WHERE id=?').run(1, pending.client_id);
    await client(app);
    expect(
      database.query('SELECT id FROM oauth_clients WHERE id=?').get(pending.client_id),
    ).toBeNull();
  } finally {
    database.close();
  }
});

test('startup removes expired registrations and respects disabled registration expiry', async () => {
  const f = fixture(true, 'pending_client_seconds=0');
  const app = launch(f);
  const old = await client(app);
  const current = await client(app, loopbackCallback, 'client_secret_post');
  expect(current.client_secret_expires_at).toBe(0);
  app.runtime.close();
  const database = new Database(f.state);
  try {
    database.query('UPDATE oauth_clients SET expires=? WHERE id=?').run(1, old.client_id);
    const restarted = launch(f);
    expect(database.query('SELECT id FROM oauth_clients WHERE id=?').get(old.client_id)).toBeNull();
    const row = database
      .query('SELECT expires FROM oauth_clients WHERE id=?')
      .get(current.client_id);
    expect(row).toEqual({ expires: Number.MAX_SAFE_INTEGER });
    await tokens(await restarted.request('/token', form(await authorize(restarted, current))));
  } finally {
    database.close();
  }
});

test('confidential registrations advertise a configurable secret expiry and public clients need no secret', async () => {
  const app = launch(fixture(true, 'client_secret_seconds=1'));
  const confidential = await client(app, loopbackCallback, 'client_secret_post');
  const publicClient = await client(app);
  expect(publicClient.client_secret_expires_at).toBeUndefined();
  expect(confidential.client_secret_expires_at).toBeGreaterThan(0);
  const grant = await authorize(app, confidential);
  await Bun.sleep(Math.max(0, (confidential.client_secret_expires_at! + 1) * 1000 - Date.now()));
  const rejected = await app.request('/token', form(grant));
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toHaveProperty('error', 'invalid_client');
});
