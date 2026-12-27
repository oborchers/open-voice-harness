import { answerOffers, syntheticOffer } from '../fixtures/voice-offer';
import { answerArgs } from '../fixtures/tool-args';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { post } from './mcp-helper';
import { recoveryProcess } from './recovery-helper';
import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken, trust } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { parseId } from '@ovh/core/contracts';
import { fakeIdp, invalidTokens } from '../fixtures/oidc-provider';
import { parseConfig } from '@ovh/core';
import { readLayer, writeLayer } from '../../packages/server/src/platform/runtime';
import { oidcProtocol } from '../../packages/server/src/platform/oidc';
import { endRunningCall } from '../../packages/server/src/platform/call-control';
import { VoiceClient } from '../../apps/web/client/controller';
import { virtualTime } from '../unit/time';
import type {
  AudioControl,
  AudioWelcome,
  CallStatus,
  ConversationSelection,
  WebRtcProvider,
  OidcConfig,
  ConversationAttachment,
  PendingInput,
  RequestAnswer,
  TypedMessage,
  UserRequestAnswer,
} from '@ovh/core/contracts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
  delete process.env['OVH_OIDC_TEST_SECRET'];
});
const origin = 'https://harness.example';
const subject: OidcConfig['allowed_users'] = [{ claim: 'sub', value: 'allowed' }];
const email: OidcConfig['allowed_users'] = [{ claim: 'email', value: 'person@example.test' }];
function setup(extra = '', allowed: OidcConfig['allowed_users'] = subject, server = '') {
  const idp = fakeIdp();
  cleanup.push(() => {
    void idp.stop();
  });
  const root = mkdtempSync(join(tmpdir(), 'ovh-oidc-'));
  const home = join(root, 'home');
  mkdirSync(home);
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[server]
host="0.0.0.0"
public_url="${origin}"
${server}
[auth]
mode="oidc"
[auth.oidc]
issuer="${idp.issuer}"
client_id="test-client"
allowed_users=[${allowed.map(({ claim, value }) => `{claim="${claim}",value="${value}"}`).join(',')}]
${extra}
`,
  );
  const options = { cwd: root, home, port: 0 };
  return { idp, options, root };
}
function launch(s: ReturnType<typeof setup>, ports: Parameters<typeof start>[1] = {}) {
  const runtime = start(s.options, ports);
  cleanup.push(() => runtime.close());
  const base = runtime.url.replace('0.0.0.0', '127.0.0.1');
  const request = (path: string, init: RequestInit = {}) =>
    fetch(base + path.replace(/^\//, ''), {
      ...init,
      redirect: 'manual',
      headers: {
        host: new URL(origin).host,
        'x-forwarded-proto': 'https',
        ...Object.fromEntries(new Headers(init.headers)),
      },
    });
  return { runtime, request, base };
}
async function begin(app: { request(path: string, init?: RequestInit): Promise<Response> }) {
  const login = await app.request('/auth/login');
  expect(login.status).toBe(303);
  const transaction = login.headers.getSetCookie()[0]!;
  const authorization = new URL(login.headers.get('location')!);
  expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
  expect(authorization.searchParams.get('redirect_uri')).toBe(`${origin}/auth/callback`);
  const provider = await fetch(authorization, { redirect: 'manual' });
  return { transaction, authorization, callback: new URL(provider.headers.get('location')!) };
}
async function login(app: { request(path: string, init?: RequestInit): Promise<Response> }) {
  const flow = await begin(app);
  const response = await app.request(flow.callback.pathname + flow.callback.search, {
    headers: { Cookie: flow.transaction },
  });
  expect(response.status).toBe(303);
  const cookie = response.headers
    .getSetCookie()
    .find((header) => header.startsWith('__Host-ovh-session='))!;
  return { cookie, response };
}

const answerPath = '/v1/requests/answer';
const approvalSettingsPath = '/v1/settings/approvals';

function answerInit(answer: UserRequestAnswer, headers: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(answer),
  };
}

function pendingAnswer(app: ReturnType<typeof launch>) {
  let next = 0;
  const answers: RequestAnswer[] = [];
  const add = (
    fields: Partial<PendingInput> = {},
    forward: () => Promise<void> = () => Promise.resolve(),
  ) => {
    const requestId = parseId('req', 'req_' + String(++next).padStart(26, '0'));
    app.runtime.inputs.add(
      {
        requestId,
        source: 'fixture',
        kind: 'permission',
        correlationId: String(next),
        question: 'Run the tests?',
        details: { command: 'bun test fixture.ts' },
        options: [
          { id: 'allow', kind: 'allow_once', label: 'Allow once' },
          { id: 'deny', kind: 'reject_once', label: 'Deny' },
        ],
        ...fields,
      },
      (value) => {
        answers.push(value);
        return forward();
      },
    );
    return { requestId, outcome: 'answered', optionId: 'allow' } as const;
  };
  return { add, answers };
}

test('only the signed-in same-origin browser can answer on the browser listener', async () => {
  const s = setup('', subject, 'api_scope="local"');
  const token = createToken(s.options, 'local-agent');
  const app = launch(s);
  const { cookie } = await login(app);
  const pending = pendingAnswer(app);
  const answer = pending.add();
  const sameOrigin = { Cookie: cookie, Origin: origin, 'Sec-Fetch-Site': 'same-origin' };
  const bearer = { Authorization: `Bearer ${token}`, Origin: origin };
  const expectPending = () => {
    expect(pending.answers).toEqual([]);
    expect(app.runtime.store.record(answer.requestId)?.state).toBe('open');
  };
  for (const [status, headers] of [
    [401, { Origin: origin }],
    [401, bearer],
    [401, { ...sameOrigin, ...bearer }],
    [403, { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' }],
    [403, { ...sameOrigin, Origin: 'null' }],
    [403, { ...sameOrigin, Origin: 'https://other.harness.example' }],
    [403, { ...sameOrigin, 'Sec-Fetch-Site': 'cross-site' }],
    [403, { ...sameOrigin, 'Sec-Fetch-Site': 'same-site' }],
    [403, { ...sameOrigin, Host: 'foreign.example', 'X-Forwarded-Host': new URL(origin).host }],
  ] as const) {
    expect((await app.request(answerPath, answerInit(answer, headers))).status).toBe(status);
    expectPending();
  }
  expect(app.runtime.apiUrl).toBeDefined();
  const local = new URL(answerPath, app.runtime.apiUrl);
  for (const headers of [{}, { Cookie: cookie }, { Authorization: bearer.Authorization }]) {
    expect((await fetch(local, answerInit(answer, headers))).status).toBe(404);
    expectPending();
  }
  expect((await app.request(answerPath, answerInit(answer, sameOrigin))).status).toBe(200);
  expect(pending.answers).toEqual([answer]);

  const next = pending.add();
  expect((await app.request('/auth/logout', { method: 'POST', headers: sameOrigin })).status).toBe(
    200,
  );
  expect((await app.request(answerPath, answerInit(next, sameOrigin))).status).toBe(401);
  expect(pending.answers).toEqual([answer]);
  expect(app.runtime.store.record(next.requestId)?.state).toBe('open');
});

test('OIDC taps retain scope limits and reject a conflicting second answer', async () => {
  const s = setup();
  const app = launch(s);
  const { cookie } = await login(app);
  const headers = { Cookie: cookie, Origin: origin };
  const pending = pendingAnswer(app);
  const send = (answer: UserRequestAnswer) => app.request(answerPath, answerInit(answer, headers));
  const taskId = parseId('task', 'task_' + '1'.repeat(26));
  const approval = { action: 'execute', context: s.root, target: 'bun test' } as const;

  const entered = Promise.withResolvers<void>();
  const forwarded = Promise.withResolvers<void>();
  const once = pending.add({ approval, taskId }, () => {
    entered.resolve();
    return forwarded.promise;
  });
  const first = { ...once, scope: 'once' } as const;
  const conflict = { requestId: once.requestId, outcome: 'declined' } as const;
  const competing = Promise.withResolvers<boolean>();
  const inputs = app.runtime.inputs;
  const dispatch = inputs.answer.bind(inputs);
  const observed = spyOn(inputs, 'answer').mockImplementation((value, automatic) => {
    const result = dispatch(value, automatic);
    if (value.outcome === 'declined') competing.resolve(true);
    return result;
  });
  const original = send(first);
  const parallel = entered.promise.then(() => send(conflict));
  try {
    // Keep the first callback open until the competing request reaches the dispatcher.
    const reached = await Promise.race([
      competing.promise,
      original.then(() => false),
      parallel.then(() => false),
    ]);
    expect(reached).toBe(true);
    expect(pending.answers).toEqual([first]);
  } finally {
    forwarded.resolve();
    observed.mockRestore();
  }
  const [accepted, rejected] = await Promise.all([original, parallel]);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual(first);
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toEqual({ error: 'Bereits beantwortet: Allow once' });
  const replay = await send(first);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(first);
  const wider = await send({ ...once, scope: 'session' });
  expect(wider.status).toBe(409);
  expect(await wider.json()).toEqual({ error: 'Bereits beantwortet: Allow once' });
  expect(pending.answers).toEqual([first]);

  const task = pending.add({ approval, taskId });
  expect(app.runtime.inputs.list().map((input) => input.requestId)).toEqual([task.requestId]);
  expect((await send({ ...task, scope: 'task' })).status).toBe(200);
  const sameTask = pending.add({ approval, taskId });
  const session = pending.add({ approval, taskId: parseId('task', 'task_' + '2'.repeat(26)) });
  expect(app.runtime.inputs.list().map((input) => input.requestId)).toEqual([session.requestId]);
  expect((await send({ ...session, scope: 'session' })).status).toBe(200);
  const otherTask = pending.add({ approval, taskId: parseId('task', 'task_' + '3'.repeat(26)) });
  expect(app.runtime.inputs.list()).toEqual([]);
  expect(pending.answers).toEqual([
    first,
    { ...task, scope: 'task' },
    { ...sameTask, scope: 'task' },
    { ...session, scope: 'session' },
    { ...otherTask, scope: 'session' },
  ]);

  const spoken = pending.add();
  const voice = await app.runtime.tools.invoke(
    'answer',
    answerArgs(spoken.requestId, { option_id: 'deny' }),
  );
  expect(JSON.parse(voice.text)).toMatchObject({ status: 'succeeded' });
  const lateTap = await send(spoken);
  expect(lateTap.status).toBe(409);
  expect(await lateTap.json()).toEqual({ error: 'Bereits beantwortet: Deny' });
  expect(pending.answers.at(-1)).toEqual({ ...spoken, optionId: 'deny' });
});

test('OIDC accepts a typed agent answer and requires a browser for automatic approval', async () => {
  const s = setup();
  const token = createToken(s.options, 'agent');
  const app = launch(s);
  const { cookie } = await login(app);
  const headers = { Cookie: cookie, Origin: origin, 'Sec-Fetch-Site': 'same-origin' };
  const pending = pendingAnswer(app);
  const { requestId } = pending.add({ kind: 'input', options: [], question: 'Which shelf?' });
  const text = { requestId, outcome: 'answered', text: 'Shelf B' } as const;
  expect((await app.request(answerPath, answerInit(text, headers))).status).toBe(200);
  expect(pending.answers).toEqual([text]);
  expect((await app.request(answerPath, answerInit(text, headers))).status).toBe(200);
  const otherText = await app.request(
    answerPath,
    answerInit({ ...text, text: 'Shelf C' }, headers),
  );
  expect(otherText.status).toBe(409);
  expect(await otherText.json()).toEqual({ error: 'Bereits beantwortet: Shelf B' });
  expect(pending.answers).toEqual([text]);

  const prepared = await app.runtime.tools.invoke('approval_mode', { mode: 'auto' });
  const { request } = (JSON.parse(prepared.text) as { result: { request: PendingInput } }).result;
  const confirm = {
    requestId: request.requestId,
    outcome: 'answered',
    optionId: 'confirm-auto',
  } as const;
  const update = (mode: string, extra: Record<string, string>) =>
    app.request(approvalSettingsPath, {
      method: 'PUT',
      headers: extra,
      body: JSON.stringify({ mode }),
    });
  const bearer = { Origin: origin, Authorization: `Bearer ${token}` };
  expect((await update('auto', bearer)).status).toBe(401);
  expect((await app.request(answerPath, answerInit(confirm, bearer))).status).toBe(401);
  expect((await update('auto', { ...headers, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
  expect(await (await app.request(approvalSettingsPath, { headers })).json()).toEqual({
    mode: 'ask',
  });
  expect((await app.request(answerPath, answerInit(confirm, headers))).status).toBe(200);
  expect(await (await app.request(approvalSettingsPath, { headers })).json()).toEqual({
    mode: 'auto',
  });
  expect((await update('ask', headers)).status).toBe(200);
  expect((await update('auto', headers)).status).toBe(200);
});

function socket(
  app: ReturnType<typeof launch>,
  cookie: string,
  authorization?: string,
  userAgent?: string,
) {
  const Socket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const ws = new Socket(app.base.replace('http:', 'ws:') + 'v1/audio', {
    protocols: ['ovh.audio.v1'],
    headers: {
      Host: new URL(origin).host,
      Origin: origin,
      Cookie: cookie,
      ...(userAgent ? { 'User-Agent': userAgent } : {}),
      ...(authorization ? { Authorization: authorization } : {}),
    },
  });
  cleanup.push(() => ws.close());
  const queue: unknown[] = [];
  const waiting: ((value: unknown) => void)[] = [];
  ws.onmessage = ({ data }) => {
    const value: unknown = typeof data === 'string' ? JSON.parse(data) : data;
    const next = waiting.shift();
    if (next) next(value);
    else queue.push(value);
  };
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('Audio socket rejected'));
  });
  const closed = new Promise<number>((resolve) => {
    ws.onclose = ({ code }) => resolve(code);
  });
  return {
    ws,
    opened,
    closed,
    next: () =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise<unknown>((resolve) => waiting.push(resolve)),
  };
}

test('hosted OIDC uses cookies for assets, audio and events and hides the local API', async () => {
  const s = setup();
  const bearer = createToken(s.options, 'agent');
  const app = launch(s);
  for (const path of ['/', '/client.js']) {
    const unsigned = await app.request(path);
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get('content-security-policy')).toStartWith("default-src 'none';");
    expect(unsigned.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await unsigned.text();
    expect(html).toContain('href="/auth/login"');
    expect(html).not.toMatch(/<script|client\.(js|css)/);
  }
  expect((await fetch(app.base)).status).toBe(403);
  const { cookie, response } = await login(app);
  expect(cookie).toContain('HttpOnly; Secure; SameSite=Lax');
  expect(cookie).toContain('Path=/');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.getSetCookie().at(-1)).toContain('__Host-ovh-login=;');
  expect((await app.request('/', { headers: { Cookie: cookie } })).status).toBe(200);
  expect((await app.request('/client.js', { headers: { Cookie: cookie } })).status).toBe(200);
  for (const path of ['/v1/config/effective', '/mcp']) {
    expect((await app.request(path, { headers: { Cookie: cookie } })).status).toBe(404);
  }
  const effective = '/v1/settings/effective';
  const apiUrl = app.runtime.apiUrl;
  if (!apiUrl) throw new Error('Expected a separate local API listener');
  expect((await app.request(effective, { headers: { Origin: origin } })).status).toBe(401);
  expect(
    (
      await app.request(effective, {
        headers: { Origin: origin, Authorization: `Bearer ${bearer}` },
      })
    ).status,
  ).toBe(401);
  const effectiveResponse = await app.request(effective, {
    headers: { Cookie: cookie, Origin: origin },
  });
  expect(effectiveResponse.status).toBe(200);
  expect(effectiveResponse.headers.get('cache-control')).toBe('no-store');
  const currentConfig =
    (await effectiveResponse.json()) as import('@ovh/core/contracts').BrowserEffectiveConfig;
  expect(currentConfig.sections.find(({ title }) => title === 'Server')?.settings).toContainEqual({
    label: 'Local API port',
    value: Number(new URL(apiUrl).port),
    source: 'listener',
  });
  expect(
    (
      await fetch(new URL(effective, apiUrl), {
        headers: { Authorization: `Bearer ${bearer}` },
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await app.request(effective, {
        headers: { Cookie: cookie, Origin: 'https://foreign.example' },
      })
    ).status,
  ).toBe(403);
  for (const path of ['/v1/session', '/v1/events']) {
    expect((await app.request(path, { headers: { Cookie: cookie } })).status).toBe(403);
    expect(
      (await app.request(path, { headers: { Cookie: cookie, Origin: 'https://foreign.example' } }))
        .status,
    ).toBe(403);
    const response = await app.request(path, {
      headers: { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(response.status).toBe(200);
    await response.body?.cancel();
  }
  expect(
    (
      await app.request('/v1/session', {
        headers: { Origin: origin, Authorization: `Bearer ${bearer}` },
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await post(app.base, 'server/discover', {}, true, {
        Host: new URL(origin).host,
        Cookie: cookie,
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await post(app.base, 'server/discover', {}, true, {
        Host: new URL(origin).host,
        Authorization: `Bearer ${bearer}`,
      })
    ).status,
  ).toBe(404);

  expect((await app.request('/v1/audio', { headers: { Cookie: cookie } })).status).toBe(403);
  expect(
    (
      await app.request('/v1/audio', {
        headers: { Cookie: cookie, Origin: 'https://foreign.example' },
      })
    ).status,
  ).toBe(403);
  const client = socket(app, cookie);
  await client.opened;
  client.ws.send(JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'] }));
  const welcome = (await client.next()) as AudioWelcome;
  expect(welcome.type).toBe('welcome');
  expect(welcome.clientGen).toBe(1);
  const bearerClient = socket(app, '', `Bearer ${bearer}`);
  expect(bearerClient.opened).rejects.toThrow();
  await bearerClient.closed;
  expect(
    (await app.request('/auth/logout', { method: 'GET', headers: { Cookie: cookie } })).status,
  ).toBe(404);
  for (const headers of [{ Cookie: cookie }, { Cookie: cookie, Origin: 'https://foreign.example' }])
    expect((await app.request('/auth/logout', { method: 'POST', headers })).status).toBe(403);
  const logout = await app.request('/auth/logout', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin },
  });
  expect(logout.status).toBe(200);
  expect(logout.headers.get('location')).toBeNull();
  expect(await logout.text()).toContain('<h1>Signed out</h1>');
  expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
  expect(await client.closed).toBe(4401);
  expect((await app.request('/', { headers: { Cookie: cookie } })).status).toBe(401);
  expect(app.runtime.store.snapshot(app.runtime.store.events(0)[0]!.sessionId).session.state).toBe(
    'detached',
  );
}, 10000);

for (const fault of [...invalidTokens, 'denied', 'unverified'] as const)
  test(`rejects ID-token ${fault}`, async () => {
    const s = setup('', fault === 'unverified' ? email : subject);
    s.idp.fault(fault);
    const app = launch(s);
    const flow = await begin(app);
    const response = await app.request(flow.callback.pathname + flow.callback.search, {
      headers: { Cookie: flow.transaction },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
    const html = await response.text();
    expect(html).toContain(
      fault === 'denied' || fault === 'unverified'
        ? '<h1>No access</h1>'
        : '<h1>Sign-in failed</h1>',
    );
    expect(html).not.toContain(email[0].value);
  });

test('binds state and PKCE to a one-use browser transaction and ignores free return paths', async () => {
  const s = setup();
  const app = launch(s);
  const first = await begin(app);
  const second = await begin(app);
  expect(first.authorization.searchParams.get('state')).not.toBe(
    second.authorization.searchParams.get('state'),
  );
  expect(first.transaction).not.toBe(second.transaction);
  expect((await app.request(first.callback.pathname + first.callback.search)).status).toBe(403);
  expect(
    (
      await app.request(first.callback.pathname + first.callback.search, {
        headers: { Cookie: second.transaction },
      })
    ).status,
  ).toBe(403);
  const valid = await app.request(first.callback.pathname + first.callback.search, {
    headers: { Cookie: first.transaction },
  });
  expect(valid.status).toBe(303);
  expect(
    (
      await app.request(first.callback.pathname + first.callback.search, {
        headers: { Cookie: first.transaction },
      })
    ).status,
  ).toBe(403);
  s.idp.rejectVerifier();
  const wrongPkce = await begin(app);
  expect(
    (
      await app.request(wrongPkce.callback.pathname + wrongPkce.callback.search, {
        headers: { Cookie: wrongPkce.transaction },
      })
    ).status,
  ).toBe(403);
  const fixed = await app.request('/auth/login?return_to=https://foreign.example');
  expect(new URL(fixed.headers.get('location')!).searchParams.get('redirect_uri')).toBe(
    `${origin}/auth/callback`,
  );
});

test('hosted OIDC shows running capability settings and refuses capability writes', async () => {
  const s = setup();
  const folder = join(s.options.home, 'profiles', 'default');
  mkdirSync(folder, { recursive: true });
  const profile = `config_version=1
[profile.agents.codex]
backend="acp"
harness="codex"
command="/private/fixture-codex"
[profile.tools]
enabled=["bash"]
`;
  const unlock = `config_version=1
[profile.tools]
enabled=["read"]
[profile.agents.claude]
backend="acp"
harness="claude"
command="fixture-claude"
[profile.agent_jobs]
agents=["claude"]
`;
  const profileFile = join(folder, 'profile.toml');
  const unlockFile = join(folder, 'unlock.toml');
  writeFileSync(profileFile, profile);
  writeFileSync(unlockFile, unlock);
  const app = launch(s);
  const { cookie } = await login(app);
  const headers = { Cookie: cookie, Origin: origin };
  // An unapplied edit on disk must not replace the running settings.
  const pending = unlock.replace('enabled=["read"]', 'enabled=["bash"]');
  writeFileSync(unlockFile, pending);
  const response = await app.request('/v1/settings/effective', { headers });
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toContain(s.root);
  expect(text).not.toContain('fixture-codex');
  expect(text).not.toContain('fixture-claude');
  const { capabilities } = JSON.parse(text) as import('@ovh/core/contracts').BrowserEffectiveConfig;
  expect(capabilities?.profileFile).toBe('OVH home: profiles/default/profile.toml');
  expect(capabilities?.tools).toContainEqual({ label: 'read', value: true, source: 'unlock' });
  expect(capabilities?.tools).toContainEqual({ label: 'bash', value: false, source: 'unlock' });
  expect(capabilities?.agents).toEqual([
    { label: 'claude', value: true, source: 'unlock' },
    { label: 'codex', value: true, source: 'profile' },
    { label: 'pi', value: false, source: 'defaults' },
    { label: 'opencode', value: false, source: 'defaults' },
    { label: 'goose', value: false, source: 'defaults' },
  ]);
  expect(capabilities?.handWork).toContainEqual({ label: 'claude', value: true, source: 'unlock' });
  expect((await app.request('/v1/settings/capabilities', { headers })).status).toBe(403);
  for (const [path, method, body] of [
    ['/v1/settings/capabilities', 'PUT', { tools: { bash: true } }],
    ['/v1/settings/capabilities/apply', 'POST', {}],
    ['/v1/settings/coding-agents', 'POST', { action: 'create', sender: 'fixture' }],
  ] as const) {
    const write = await app.request(path, {
      method,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(write.status).toBe(403);
  }
  expect(readFileSync(unlockFile, 'utf8')).toBe(pending);
  expect(readFileSync(profileFile, 'utf8')).toBe(profile);
});

test('verified email matching is case-insensitive, credentials rotate, and hashed sessions survive restart', async () => {
  const s = setup('', email);
  let app = launch(s);
  const one = await login(app);
  const flow = await begin(app);
  const rotated = await app.request(flow.callback.pathname + flow.callback.search, {
    headers: { Cookie: `${flow.transaction.split(';')[0]}; ${one.cookie.split(';')[0]}` },
  });
  const two = rotated.headers.getSetCookie().find((c) => c.startsWith('__Host-ovh-session='))!;
  expect(two).not.toBe(one.cookie);
  expect((await app.request('/', { headers: { Cookie: one.cookie } })).status).toBe(401);
  app.runtime.close();
  app = launch(s);
  expect((await app.request('/', { headers: { Cookie: two } })).status).toBe(200);
  const credential = two.split(';')[0]!.split('=')[1]!;
  expect(
    readFileSync(join(s.options.home, 'state/runtime.sqlite')).includes(Buffer.from(credential)),
  ).toBe(false);
  const db = new Database(join(s.options.home, 'state/runtime.sqlite'), { readonly: true });
  try {
    expect(db.query('SELECT digest FROM browser_sessions').get()).toEqual({
      digest: createHash('sha256').update(credential).digest('hex'),
    });
  } finally {
    db.close();
  }

  expect((await app.request('/auth/session', { headers: { Cookie: two } })).status).toBe(200);
});

test('supports a new JWKS key after provider rotation', async () => {
  const s = setup();
  const app = launch(s);
  await login(app);
  s.idp.rotate();
  await login(app);
  expect(s.idp.reads()).toBeGreaterThan(1);
});

test('idle expiry denies access and open audio renews idle only until its absolute deadline', async () => {
  // Expiry reads a clock that only this test moves, so a slow runner cannot use up a session. The
  // renewal of the open audio still runs on its own timer, every half of the idle time.
  const start = Date.now();
  const at = (ms: number) => setSystemTime(new Date(start + ms));
  cleanup.push(() => setSystemTime());
  at(0);
  const s = setup('session_seconds=1\nmax_session_seconds=2');
  const app = launch(s);
  const inactive = await login(app);
  at(1100);
  expect((await app.request('/', { headers: { Cookie: inactive.cookie } })).status).toBe(401);
  // Signed in at 1100: idle until 2100, absolute deadline at 3100.
  const { cookie } = await login(app);
  const client = socket(app, cookie);
  await client.opened;
  client.ws.send(JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'] }));
  await client.next();
  const db = new Database(join(s.options.home, 'state/runtime.sqlite'), { readonly: true });
  cleanup.push(() => db.close());
  const expires = () =>
    (db.query('SELECT expires FROM browser_sessions').get() as { expires: number }).expires - start;
  at(1800);
  for (let i = 0; i < 300 && expires() !== 2800; i++) await Bun.sleep(10);
  expect(expires()).toBe(2800);
  // Past the idle time of the sign-in, only the renewal keeps it.
  at(2300);
  expect((await app.request('/', { headers: { Cookie: cookie } })).status).toBe(200);
  at(3100);
  expect(await client.closed).toBe(4401);
  expect((await app.request('/', { headers: { Cookie: cookie } })).status).toBe(401);
});

test('OIDC protocol rejects insecure issuers and missing environment secrets', () => {
  const settings: OidcConfig = {
    issuer: 'http://remote.example',
    client_id: 'test-client',
    allowed_users: [{ claim: 'sub', value: 'allowed' }],
  };
  expect(() => oidcProtocol(settings)).toThrow('HTTPS');
  expect(() =>
    oidcProtocol({
      ...settings,
      issuer: 'https://provider.example',
      client_secret_env: 'OVH_OIDC_TEST_SECRET',
    }),
  ).toThrow('missing');
});

test('logout closes an authenticated WebRTC provider session through the leased control socket', async () => {
  const s = setup();
  writeFileSync(
    join(s.options.home, 'config.toml'),
    readFileSync(join(s.options.home, 'config.toml'), 'utf8') +
      `
[profile]
prompt="Fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="test-backend"
`,
  );
  let providerClosed = false;
  let mediaClosed = false;
  const provider: WebRtcProvider = {
    create() {
      return Promise.resolve({
        answer: 'fixture-answer',
        attach() {
          return Promise.resolve({
            send(data) {
              if ((JSON.parse(data) as { type: string }).type === 'session.close')
                providerClosed = true;
              return true;
            },
            close() {
              mediaClosed = true;
            },
          });
        },
        close() {
          providerClosed = true;
          return Promise.resolve();
        },
      });
    },
  };
  const app = launch(s, { webRtc: provider });
  const { cookie } = await login(app);
  const client = socket(app, cookie);
  await client.opened;
  client.ws.send(JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'] }));
  const welcome = (await client.next()) as AudioWelcome;
  expect(await client.next()).toMatchObject({ type: 'rtc.offer_requested' });
  client.ws.send(
    JSON.stringify({
      type: 'webrtc_offer',
      clientGen: welcome.clientGen,
      providerGen: welcome.providerGen,
      playbackEpoch: welcome.playbackEpoch,
      sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=ice-pwd:fixture\r\n',
    }),
  );
  let answer = false;
  while (!answer) {
    const event = (await client.next()) as { type: string; reason?: string };
    answer = event.type === 'connection' && event.reason === 'webrtc_answer';
  }
  await app.request('/auth/logout', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin },
  });
  expect(await client.closed).toBe(4401);
  expect(providerClosed).toBe(true);
  expect(mediaClosed).toBe(true);
}, 5000);

test('startup rejects unsupported modes, missing OIDC settings, empty allowlists and non-HTTPS public URLs', () => {
  for (const change of [
    (text: string) => text.replace('mode="oidc"', 'mode="unsupported"'),
    (text: string) => text.slice(0, text.indexOf('[auth.oidc]')),
    (text: string) =>
      text.replace('allowed_users=[{claim="sub",value="allowed"}]', 'allowed_users=[]'),
    (text: string) => text.replace(origin, 'http://harness.example'),
    (text: string) => text.replace(`public_url="${origin}"`, ''),
  ]) {
    const s = setup();
    const path = join(s.options.home, 'config.toml');
    writeFileSync(path, change(readFileSync(path, 'utf8')));
    expect(() => start(s.options)).toThrow();
  }
});

test('confidential clients consume the secret only from the environment, and effective config omits the reference', async () => {
  process.env['OVH_OIDC_TEST_SECRET'] = 'fixture-secret';
  const s = setup('client_secret_env="OVH_OIDC_TEST_SECRET"', email);
  s.idp.requireClientSecret('fixture-secret');
  const token = createToken(s.options, 'agent');
  const app = launch(s);
  const { response: accepted } = await login(app);
  expect(s.idp.exchanges()).toBe(1);
  expect(accepted.headers.get('cache-control')).toBe('no-store');
  expect(accepted.headers.get('referrer-policy')).toBe('no-referrer');
  const cookies = accepted.headers.getSetCookie();
  expect(cookies).toHaveLength(2);
  expect(cookies[0]).toMatch(
    /^__Host-ovh-session=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/,
  );
  expect(cookies[1]).toBe('__Host-ovh-login=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
  const response = await fetch(app.runtime.apiUrl! + 'v1/config/effective', {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  const config = await response.text();
  expect(config).not.toContain('OVH_OIDC_TEST_SECRET');
  expect(config).not.toContain('fixture-secret');
  s.idp.fault('HS256');
  const flow = await begin(app);
  expect(
    (
      await app.request(flow.callback.pathname + flow.callback.search, {
        headers: { Cookie: flow.transaction },
      })
    ).status,
  ).toBe(403);
});

test('a subject allowlist follows the account after its legacy email is reassigned', async () => {
  const s = setup('', email);
  const app = launch(s);
  const legacy = await login(app);
  app.runtime.close();
  const config = join(s.options.home, 'config.toml');
  const layer = parseConfig(readLayer(config));
  layer.auth!.oidc!.allowed_users = subject;
  writeLayer(config, layer);
  const migrated = launch(s);
  expect(
    (await migrated.request('/auth/session', { headers: { Cookie: legacy.cookie } })).status,
  ).toBe(401);
  s.idp.identity('allowed', 'new-address@example.test');
  const account = await login(migrated);
  expect(
    (await migrated.request('/auth/session', { headers: { Cookie: account.cookie } })).status,
  ).toBe(200);
  s.idp.identity('another-subject', email[0].value);
  const attempt = await begin(migrated);
  expect(
    (
      await migrated.request(attempt.callback.pathname + attempt.callback.search, {
        headers: { Cookie: attempt.transaction },
      })
    ).status,
  ).toBe(403);
});

test('an expired email session requires a fresh provider identity check', async () => {
  const s = setup('session_seconds=1', email);
  const app = launch(s);
  const { cookie } = await login(app);
  expect(s.idp.exchanges()).toBe(1);
  expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(200);
  expect(s.idp.exchanges()).toBe(1);
  await Bun.sleep(1100);
  expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(401);
  s.idp.fault('unverified');
  const flow = await begin(app);
  expect(flow.authorization.searchParams.get('scope')).toBe('openid email');
  const response = await app.request(flow.callback.pathname + flow.callback.search, {
    headers: { Cookie: `${flow.transaction.split(';')[0]}; ${cookie.split(';')[0]}` },
  });
  expect(response.status).toBe(403);
  expect(s.idp.exchanges()).toBe(2);
  expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(401);
});

test('logout revokes the same identity across browsers and preserves other identities', async () => {
  const other = { claim: 'email', value: 'other@example.test' };
  const s = setup('', [...email, other]);
  let app = launch(s);
  const first = await login(app);
  const second = await login(app);
  s.idp.identity('other-subject', other.value);
  const separate = await login(app);
  const audio = socket(app, second.cookie);
  await audio.opened;
  const events = await app.request('/v1/events', {
    headers: { Cookie: second.cookie, Origin: origin },
  });
  expect(events.status).toBe(200);
  const reader = events.body!.getReader();
  expect((await reader.read()).done).toBe(false);
  const flow = await begin(app);
  const logoutHeaders = {
    Cookie: `${first.cookie.split(';')[0]}; ${flow.transaction.split(';')[0]}`,
    Origin: origin,
  };
  expect((await app.request('/auth/logout', { headers: logoutHeaders })).status).toBe(404);
  expect(
    (
      await app.request('/auth/logout', {
        method: 'POST',
        headers: { ...logoutHeaders, Origin: 'https://foreign.example' },
      })
    ).status,
  ).toBe(403);
  expect((await app.request('/auth/session', { headers: { Cookie: second.cookie } })).status).toBe(
    200,
  );
  expect(
    (await app.request('/auth/logout', { method: 'POST', headers: logoutHeaders })).status,
  ).toBe(200);
  expect(await audio.closed).toBe(4401);
  while (!(await reader.read()).done) {
    /* Consume buffered events until revocation. */
  }
  expect(
    (
      await app.request(flow.callback.pathname + flow.callback.search, {
        headers: { Cookie: flow.transaction },
      })
    ).status,
  ).toBe(403);
  app.runtime.close();
  app = launch(s);
  for (const { cookie } of [first, second])
    expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(401);
  expect(
    (await app.request('/auth/session', { headers: { Cookie: separate.cookie } })).status,
  ).toBe(200);
});

test('logout stays signed out without another authorization request, and clears expired or unknown cookies with the same attributes', async () => {
  const s = setup('session_seconds=1');
  const app = launch(s);
  const { cookie } = await login(app);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  for (const credential of [cookie, '__Host-ovh-session=unknown', '']) {
    const response = await fetch(app.base + 'auth/logout', {
      method: 'POST',
      redirect: 'follow',
      headers: { Host: new URL(origin).host, Origin: origin, Cookie: credential },
    });
    expect(response.status).toBe(200);
    expect(response.redirected).toBe(false);
    expect(response.headers.get('location')).toBeNull();
    const html = await response.text();
    expect(html).toContain('<h1>Signed out</h1>');
    expect(html).toContain('href="/auth/login"');
    expect(response.headers.getSetCookie()).toEqual([
      '__Host-ovh-session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
      '__Host-ovh-login=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0',
    ]);
    expect(
      (await app.request('/auth/logout', { method: 'POST', headers: { Cookie: credential } }))
        .status,
    ).toBe(403);
  }
  expect((await app.request('/', { headers: { Cookie: cookie } })).status).toBe(401);
}, 5000);

test('SIGKILL retains OIDC login and logout, but cannot replay an unfinished browser transaction', async () => {
  const s = setup();
  const processes: Awaited<ReturnType<typeof recoveryProcess>>[] = [];
  async function childApp() {
    const child = await recoveryProcess(s.options);
    processes.push(child);
    const base = child.url.replace('0.0.0.0', '127.0.0.1');
    const request = (path: string, init: RequestInit = {}) =>
      fetch(base + path.replace(/^\//, ''), {
        ...init,
        redirect: 'manual',
        headers: {
          Host: new URL(origin).host,
          'X-Forwarded-Proto': 'https',
          ...Object.fromEntries(new Headers(init.headers)),
        },
      });
    return { child, request };
  }
  try {
    let app = await childApp();
    const unfinished = await begin(app);
    const { cookie } = await login(app);
    expect(await app.child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
    app = await childApp();
    expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(200);
    const callback = unfinished.callback.pathname + unfinished.callback.search;
    expect(
      (await app.request(callback, { headers: { Cookie: unfinished.transaction } })).status,
    ).toBe(403);
    const headers = { Cookie: cookie, Origin: origin };
    expect((await app.request('/auth/logout', { method: 'POST', headers })).status).toBe(200);
    expect(await app.child.kill()).toEqual({ code: null, signal: 'SIGKILL' });
    app = await childApp();
    expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(401);
    expect(
      (await app.request(callback, { headers: { Cookie: unfinished.transaction } })).status,
    ).toBe(403);
    const fresh = await login(app);
    expect((await app.request('/auth/session', { headers: { Cookie: fresh.cookie } })).status).toBe(
      200,
    );
  } finally {
    for (const child of processes.reverse()) await child.kill();
  }
});

test('OIDC provider disconnect during callback cannot create a session or revoke an existing login', async () => {
  const s = setup();
  const app = launch(s);
  const { cookie } = await login(app);
  const flow = await begin(app);
  await s.idp.stop();
  const failed = await app.request(flow.callback.pathname + flow.callback.search, {
    headers: { Cookie: flow.transaction },
  });
  expect(failed.status).toBe(403);
  expect(
    failed.headers.getSetCookie().some((value) => value.startsWith('__Host-ovh-session=')),
  ).toBe(false);
  expect((await app.request('/auth/session', { headers: { Cookie: cookie } })).status).toBe(200);
});

for (const scope of ['', 'api_scope="local"'])
  test(`separate loopback API keeps the public OIDC browser usable (${scope || 'safe default'})`, async () => {
    const s = setup('', subject, scope);
    const token = createToken(s.options, 'local-agent');
    const app = launch(s, {
      textModel: {
        turn: () => Promise.resolve({ text: 'Fixture answer', toolCalls: [], finish: 'stop' }),
      },
    });
    const base = app.runtime.apiUrl!;
    const authorization = { Authorization: `Bearer ${token}` };
    expect(base).toStartWith('http://127.0.0.1:');
    expect(base).not.toBe(app.base);
    expect(app.runtime.config.values.server.api_port).toBe(Number(new URL(base).port));
    expect(app.runtime.config.origins['server.api_port']).toBe('listener');
    expect((await app.request('/')).status).toBe(401);
    const { cookie } = await login(app);
    for (const path of ['/', '/client.js'])
      expect((await app.request(path, { headers: { Cookie: cookie } })).status).toBe(200);
    for (const path of ['/v1/session', '/v1/events', '/v1/conversations']) {
      const response = await app.request(path, { headers: { Cookie: cookie, Origin: origin } });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const conversations = await app.request('/v1/conversations', {
      headers: { Cookie: cookie, Origin: origin },
    });
    const selection = (await conversations.json()) as { selectedId: string };
    const conversation = `/v1/conversations/${selection.selectedId}`;
    const browserHeaders = { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' };
    const upload = await app.request(`${conversation}/attachments`, {
      method: 'POST',
      headers: { ...browserHeaders, 'Idempotency-Key': 'browser-upload' },
      body: JSON.stringify({ name: 'fixture.txt', mediaType: 'text/plain', data: 'Zml4dHVyZQ==' }),
    });
    expect(upload.status).toBe(200);
    const attachment = (await upload.json()) as ConversationAttachment;
    const submitted = await app.request(`${conversation}/messages`, {
      method: 'POST',
      headers: { ...browserHeaders, 'Idempotency-Key': 'browser-message' },
      body: JSON.stringify({ text: 'Fixture question', attachments: [attachment.id] }),
    });
    expect(submitted.status).toBe(200);
    const message = (await submitted.json()) as TypedMessage;
    const readPaths = [
      `${conversation}/messages/${message.id}`,
      `${conversation}/attachments/${attachment.id}`,
    ];
    for (const path of readPaths) {
      expect((await app.request(path, { headers: browserHeaders })).status).toBe(200);
      expect(
        (
          await app.request(path, {
            headers: { Cookie: cookie, Origin: 'https://foreign.example' },
          })
        ).status,
      ).toBe(403);
      expect((await app.request(path, { headers: { Origin: origin } })).status).toBe(401);
      expect((await fetch(new URL(path, base), { headers: authorization })).status).toBe(404);
    }
    expect(await (await app.request(readPaths[1]!, { headers: browserHeaders })).text()).toBe(
      'fixture',
    );
    for (const path of [`${conversation}/messages`, `${conversation}/attachments`]) {
      expect(
        (
          await app.request(path, {
            method: 'POST',
            headers: { Cookie: cookie, Origin: 'https://foreign.example' },
          })
        ).status,
      ).toBe(403);
      expect(
        (await fetch(new URL(path, base), { method: 'POST', headers: authorization })).status,
      ).toBe(404);
    }
    const audio = socket(app, cookie);
    await audio.opened;
    audio.ws.close();
    await audio.closed;
    for (const path of [
      '/mcp',
      '/mcp/new',
      '/v1',
      '/v1/config/effective',
      '/v1/agents/jobs',
      '/v1/conversations/new/future',
    ]) {
      for (const host of [
        new URL(origin).host,
        new URL(base).host,
        new URL(app.base).host,
        'forged.example',
      ]) {
        expect(
          (
            await app.request(path, {
              headers: {
                ...authorization,
                Cookie: cookie,
                Host: host,
                Origin: origin,
                Forwarded: `host=${new URL(base).host};for=127.0.0.1`,
                'X-Forwarded-Host': new URL(base).host,
                'X-Forwarded-For': '127.0.0.1',
              },
            })
          ).status,
        ).toBe(404);
      }
      expect((await app.request(path)).status).toBe(404);
    }
    expect(
      (await app.request('/v1/session', { method: 'POST', headers: authorization })).status,
    ).toBe(404);
    expect((await post(app.base, 'server/discover', {}, true, authorization)).status).toBe(404);
    for (const headers of [{}, { Cookie: cookie }, { Authorization: 'Bearer invalid' }]) {
      expect((await fetch(base + 'v1/config/effective', { headers })).status).toBe(401);
      expect((await post(base, 'server/discover', {}, true, headers)).status).toBe(401);
    }
    const discovered = await post(base, 'server/discover', {}, true, authorization);
    expect(discovered.status).toBe(200);
    expect(await discovered.json()).toHaveProperty('result');
    const configResponse = await fetch(base + 'v1/config/effective', { headers: authorization });
    expect(configResponse.status).toBe(200);
    const config = (await configResponse.json()) as {
      values: { server: { api_scope: string; api_port: number } };
    };
    expect(config.values.server.api_scope).toBe('local');
    expect(config.values.server.api_port).toBe(Number(new URL(base).port));
    const sessionCreation = {
      method: 'POST',
      headers: { ...authorization, 'Idempotency-Key': 'local-session' },
    };
    expect((await fetch(base + 'v1/session', sessionCreation)).status).toBe(404);
    expect((await fetch(base + 'v1/conversations', sessionCreation)).status).toBe(404);
    const created = await app.request('/v1/conversations', {
      method: 'POST',
      headers: { ...browserHeaders, 'Idempotency-Key': 'browser-conversation' },
    });
    expect(created.status).toBe(200);
    expect(await created.json()).toHaveProperty('snapshot.session.id');
    for (const path of [
      '',
      'client.js',
      'auth/login',
      'settings/secrets',
      'v1/audio',
      'v1/session',
      'v1/events',
      'v1/conversations',
    ])
      expect(
        (
          await fetch(base + path, {
            headers: {
              ...authorization,
              Cookie: cookie,
              Host: new URL(origin).host,
              Origin: origin,
            },
          })
        ).status,
      ).toBe(404);
    for (const host of [new URL(origin).host, 'foreign.example', '127.0.0.1:1'])
      expect(
        (
          await fetch(base + 'v1/config/effective', {
            headers: {
              ...authorization,
              Host: host,
              'X-Forwarded-Host': new URL(base).host,
              'X-Forwarded-For': '127.0.0.1',
            },
          })
        ).status,
      ).toBe(403);
    for (const originValue of [origin, 'https://foreign.example', 'null'])
      expect(
        (
          await fetch(base + 'v1/config/effective', {
            headers: { ...authorization, Origin: originValue },
          })
        ).status,
      ).toBe(403);
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const localOrigin = `http://${host}:${new URL(base).port}`;
      expect(
        (
          await fetch(base + 'v1/config/effective', {
            headers: { ...authorization, Host: new URL(localOrigin).host, Origin: localOrigin },
          })
        ).status,
      ).toBe(200);
    }
    // The local API origin never extends the browser or secret-settings boundary.
    for (const path of ['/', '/v1/session', '/settings/secrets'])
      expect(
        (await app.request(path, { headers: { ...authorization, Host: new URL(base).host } }))
          .status,
      ).toBe(403);
    expect(
      (await app.request('/v1/session', { headers: { Cookie: cookie, Origin: base.slice(0, -1) } }))
        .status,
    ).toBe(403);
    app.runtime.close();
    for (const address of [app.base, base]) expect(fetch(address)).rejects.toThrow();
  });

test('hosted browser operators see rule file locations relative to home or project', async () => {
  const s = setup();
  s.options.cwd = join(s.root, 'project');
  mkdirSync(s.options.cwd);
  trust(s.options);
  writeFileSync(join(s.options.home, 'AGENTS.md'), 'Private global rule text');
  writeFileSync(join(s.options.cwd, 'CLAUDE.md'), 'Private project rule text');
  const app = launch(s);
  const instructions = '/v1/settings/instructions';
  expect((await app.request(instructions)).status).toBe(401);
  const { cookie } = await login(app);
  const response = await app.request(instructions, { headers: { Cookie: cookie, Origin: origin } });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    next: {
      levels: [
        { kind: 'global-rule', file: { path: '~/home/AGENTS.md', loaded: true } },
        { kind: 'project-rule', file: { path: './CLAUDE.md', loaded: true } },
      ],
    },
  });
  writeFileSync(join(s.options.cwd, 'AGENTS.md'), 'New private rule text');
  expect(
    (await app.request(instructions, { method: 'POST', headers: { Origin: origin } })).status,
  ).toBe(401);
  expect(
    (
      await app.request(instructions, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'https://foreign.example' },
      })
    ).status,
  ).toBe(403);
  const headers = { Cookie: cookie, Origin: origin };
  const before = await app.request(instructions, { headers });
  expect(await before.text()).not.toContain('./AGENTS.md');
  const after = await app.request(instructions, { method: 'POST', headers });
  expect(after.status).toBe(200);
  const payload = await after.text();
  expect(payload).toContain('./AGENTS.md');
  expect(payload).not.toMatch(/Private (?:global|project)|New private/);
});

test('only the browser call owner or a direct local bearer can end a hosted call', async () => {
  const other = { claim: 'email', value: 'elsewhere@example.test' };
  const s = setup('', [...email, other]);
  const app = launch(s);
  const owner = await login(app);
  s.idp.identity('other-subject', other.value);
  const separate = await login(app);
  const local = createToken(s.options, 'call-control-test');
  const authorization = { Authorization: `Bearer ${local}` };
  const audio = socket(app, owner.cookie);
  await audio.opened;
  answerOffers(audio.ws);
  audio.ws.send(
    JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }),
  );
  expect(await audio.next()).toMatchObject({ type: 'welcome' });

  const end = (headers?: Record<string, string>) =>
    app.request('/v1/call/end', { method: 'POST', headers: { Origin: origin, ...headers } });
  expect((await end()).status).toBe(401);
  expect((await end({ Cookie: separate.cookie })).status).toBe(403);
  expect((await end(authorization)).status).toBe(401);
  const localEnd = new URL('/v1/call/end', app.runtime.apiUrl);
  const denied = await endRunningCall(s.options.home, undefined).catch((error: unknown) => error);
  expect(String(denied)).toContain('Set OVH_CALL_TOKEN');
  const proxied = await fetch(localEnd, {
    method: 'POST',
    headers: { ...authorization, 'x-forwarded-for': '127.0.0.1' },
  });
  expect(proxied.status).toBe(403);
  expect(await (await end({ Cookie: owner.cookie })).json()).toEqual({ ended: true });
  await audio.closed;

  const another = socket(app, owner.cookie);
  await another.opened;
  answerOffers(another.ws);
  another.ws.send(
    JSON.stringify({ type: 'hello', version: 1, newStart: true, capabilities: ['rtc'] }),
  );
  expect(await another.next()).toMatchObject({ type: 'welcome' });
  expect(await endRunningCall(s.options.home, local)).toEqual({ ended: true });
  await another.closed;
});

async function operatorAudio(app: ReturnType<typeof launch>, cookie: string, resumeToken?: string) {
  const audio = socket(app, cookie, undefined, 'Mozilla/5.0 (iPhone)');
  await audio.opened;
  answerOffers(audio.ws);
  audio.ws.send(
    JSON.stringify({
      type: 'hello',
      version: 1,
      capabilities: ['rtc'],
      ...(resumeToken === undefined ? { newStart: true } : { resumeToken }),
    }),
  );
  const welcome = (await audio.next()) as AudioWelcome;
  expect(welcome.type).toBe('welcome');
  return { ...audio, welcome };
}

test('independent sign-ins can end only the displayed call after a reconnect, takeover or switch', async () => {
  const s = setup('', [...email, { claim: 'email', value: 'elsewhere@example.test' }]);
  const token = createToken(s.options, 'call-control-agent');
  const app = launch(s);
  const owner = await login(app);
  const observer = await login(app);
  s.idp.identity('other-subject', 'elsewhere@example.test');
  const otherOwner = await login(app);

  const get = (cookie = observer.cookie) =>
    app.request('/v1/call', { headers: { Cookie: cookie, Origin: origin } });
  const end = (id: string, cookie = observer.cookie) =>
    app.request(`/v1/call/${id}/end`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin },
    });
  const read = async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    return ((await response.json()) as CallStatus).call!;
  };

  const first = await operatorAudio(app, owner.cookie);
  const original = await read();
  expect(original.device).toBe('iPhone');
  expect(await (await get(otherOwner.cookie)).json()).toEqual({ call: null });
  expect(await (await end(original.id, otherOwner.cookie)).json()).toEqual({ ended: false });
  expect((await app.request('/v1/call')).status).toBe(401);
  expect(
    (
      await app.request(`/v1/call/${original.id}/end`, {
        method: 'POST',
        headers: { Origin: origin },
      })
    ).status,
  ).toBe(401);
  const authorization = { Authorization: `Bearer ${token}`, Origin: origin };
  for (const [path, method] of [
    ['/v1/call', 'GET'],
    [`/v1/call/${original.id}/end`, 'POST'],
  ] as const) {
    expect((await app.request(path, { method, headers: authorization })).status).toBe(401);
    expect(
      (await fetch(new URL(path, app.runtime.apiUrl), { method, headers: authorization })).status,
    ).toBe(404);
  }

  first.ws.close();
  await first.closed;
  expect(await read()).toMatchObject({ id: original.id, state: 'disconnected' });
  const reconnected = await operatorAudio(app, owner.cookie, first.welcome.resumeToken);
  expect(reconnected.welcome.resumed).toBe(true);
  expect(await read()).toMatchObject({ id: original.id, conversationId: original.conversationId });

  const replacement = await operatorAudio(app, owner.cookie, 'obsolete-token');
  expect(replacement.welcome.resumed).toBe(false);
  await reconnected.closed;
  const displayed = await read();
  expect(displayed.conversationId).toBe(original.conversationId);
  expect(displayed.id).not.toBe(original.id);
  expect(await (await end(original.id)).json()).toEqual({ ended: false });
  expect(await read()).toMatchObject({ id: displayed.id });
  expect(await (await end(displayed.id)).json()).toEqual({ ended: true });
  await replacement.closed;

  const successor = await operatorAudio(app, owner.cookie);
  expect(await (await end(displayed.id)).json()).toEqual({ ended: false });
  const beforeSwitch = await read();
  const switched = (await (
    await app.request('/v1/conversations', {
      method: 'POST',
      headers: { Cookie: observer.cookie, Origin: origin, 'Idempotency-Key': 'switch-call' },
    })
  ).json()) as ConversationSelection;
  await successor.closed;
  expect(await (await get()).json()).toEqual({ call: null });
  await operatorAudio(app, owner.cookie);
  expect(await (await end(beforeSwitch.id)).json()).toEqual({ ended: false });
  expect(await read()).toMatchObject({ conversationId: switched.conversation.id });
}, 10_000);

function browserController(connect: () => ReturnType<typeof socket>) {
  const time = virtualTime();
  const hellos: Extract<AudioControl, { type: 'hello' }>[] = [];
  const sent: string[] = [];
  let audio: ReturnType<typeof socket>;
  let changed = Promise.withResolvers<void>();
  let status = '';
  let closed = 0;
  let captureStopped = 0;
  const client = new VoiceClient({
    scheduler: time.scheduler,
    status(reason) {
      status = reason;
      changed.resolve();
      changed = Promise.withResolvers<void>();
    },
    device: () => ({
      prepare: () => Promise.resolve(),
      offer: () => Promise.resolve(syntheticOffer),
      answer: () => Promise.resolve(),
      configure: () => Promise.resolve(),
      receive() {},
      stop() {},
      stopCapture() {
        captureStopped++;
        return 0;
      },
      play: () => Promise.resolve(),
      close() {
        closed++;
        return Promise.resolve();
      },
    }),
    connect(events) {
      const { ws, opened, closed } = (audio = connect());
      ws.onmessage = ({ data }) => events.data(data as string);
      void opened.then(() => events.open());
      void closed.then(() => events.closed());
      return {
        send(data) {
          if (ws.readyState !== WebSocket.OPEN) return false;
          if (typeof data === 'string') {
            const control = JSON.parse(data) as AudioControl;
            sent.push(control.type);
            if (control.type === 'hello') hellos.push(control);
          }
          ws.send(typeof data === 'string' ? data : new Uint8Array(data));
          return true;
        },
        close: () => ws.close(),
      };
    },
  });
  async function waitFor(phase: VoiceClient['phase']) {
    while (client.phase !== phase) await changed.promise;
  }
  return {
    hellos,
    sent,
    get status() {
      return status;
    },
    get device() {
      return { closed, captureStopped };
    },
    get phase() {
      return client.phase;
    },
    async start() {
      await client.start();
      await waitFor('active');
    },
    async lose() {
      audio.ws.close();
      await audio.closed;
      await waitFor('reconnecting');
    },
    async retry(phase: 'idle' | 'active') {
      time.advance(4000);
      await waitFor(phase);
      // An ended call is idle before its device has closed.
      await Bun.sleep(0);
    },
    end: () => client.finish(),
  };
}

for (const scenario of ['resume', 'ended', 'same conversation', 'other conversation', 'restart']) {
  test(`the web controller reconnects safely after ${scenario}`, async () => {
    const config = setup();
    let app = launch(config);
    const phoneLogin = await login(app);
    const desktopLogin = await login(app);
    const headers = { Cookie: desktopLogin.cookie, Origin: origin };
    const phone = browserController(() =>
      socket(app, phoneLogin.cookie, undefined, 'Mozilla/5.0 (iPhone)'),
    );
    const desktop = browserController(() => socket(app, desktopLogin.cookie));
    const status = async () =>
      ((await (await app.request('/v1/call', { headers })).json()) as CallStatus).call;
    const end = async (id: string): Promise<unknown> =>
      (await app.request(`/v1/call/${id}/end`, { method: 'POST', headers })).json();

    await phone.start();
    const original = (await status())!;
    expect(original.device).toBe('iPhone');
    await phone.lose();
    expect(await status()).toMatchObject({ id: original.id, state: 'disconnected' });
    if (scenario === 'resume') {
      await phone.retry('active');
      expect(await status()).toMatchObject({
        id: original.id,
        conversationId: original.conversationId,
      });
      expect(phone.hellos[1]?.capabilities).toEqual(['rtc', 'resume-only']);
      expect(typeof phone.hellos[1]?.resumeToken).toBe('string');
      expect(phone.hellos[1]).not.toHaveProperty('newStart');
      expect(phone.device.captureStopped).toBe(0);
      await phone.end();
      return;
    }

    expect(await end(original.id)).toEqual({ ended: true });
    expect(await status()).toBeNull();
    if (scenario === 'restart') {
      app.runtime.close();
      app = launch(config);
    }
    if (scenario === 'other conversation') {
      const selected = await app.request('/v1/conversations', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'switch-away' },
      });
      expect(selected.status).toBe(200);
    }
    if (scenario.endsWith('conversation')) await desktop.start();
    const successor = await status();
    if (successor) {
      expect(successor.id).not.toBe(original.id);
      expect(successor.conversationId === original.conversationId).toBe(
        scenario === 'same conversation',
      );
    }

    await phone.retry('idle');
    expect(phone.status).toBe(scenario === 'ended' ? 'call_ended' : 'resume_unavailable');
    expect(phone.device).toEqual({ closed: 1, captureStopped: 1 });
    expect(phone.sent).not.toContain('finish');
    expect(await end(original.id)).toEqual({ ended: false });
    expect((await status())?.id).toBe(successor?.id);
    if (successor) {
      expect(desktop.phase).toBe('active');
      expect(await status()).toMatchObject({
        conversationId: successor.conversationId,
        state: 'ready',
      });
      await desktop.end();
    }
  });
}

test('the inbox shares the operator browser boundary for reads and cleanup', async () => {
  const s = setup('', subject, 'api_scope="local"');
  const token = createToken(s.options, 'local-agent');
  const app = launch(s);
  const { cookie } = await login(app);
  const list = '/v1/inbox?kind=notice';
  const id = parseId('msg', 'msg_00000000000000000000000001');
  const hide = `/v1/inbox/${id}/hide`;
  const sameOrigin = { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' };
  const mutation = { method: 'PUT', headers: { ...sameOrigin, Origin: origin } };
  expect((await app.request(list)).status).toBe(403);
  expect((await app.request(list, { headers: { Origin: origin } })).status).toBe(401);
  expect((await app.request(list, { headers: { Cookie: cookie } })).status).toBe(403);
  expect(
    (await app.request(list, { headers: { Authorization: `Bearer ${token}`, Origin: origin } }))
      .status,
  ).toBe(401);
  const read = await app.request(list, { headers: sameOrigin });
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual({ items: [] });
  expect((await app.request(hide, { method: 'PUT', headers: sameOrigin })).status).toBe(403);
  expect((await app.request(hide, mutation)).status).toBe(404);
  expect(
    (
      await fetch(new URL(list, app.runtime.apiUrl), {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).status,
  ).toBe(404);
});
