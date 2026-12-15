import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { expect, test } from 'bun:test';
import { BrowserSessions, effectiveConfig } from '@ovh/core';
import type { RuntimeConfig, SecretAudit, SecretStore, OidcConfig } from '@ovh/core/contracts';
import { BrowserAuth } from '../../packages/server/src/ingress/browser-auth';
import { secretSettings } from '../../packages/server/src/ingress/secret-settings';
import { secretSlots } from '../../packages/server/src/bootstrap/secret-settings';
import { harness } from './helpers';

const origin = 'http://localhost:7878';
function fixture(config: RuntimeConfig = effectiveConfig([], false).values) {
  let now = 0;
  let failRead = false;
  let failWrite = false;
  const values = new Map<string, string>();
  const audits: SecretAudit[] = [];
  const backend: SecretStore = {
    get(name) {
      if (failRead) return Promise.reject(new Error('synthetic-sentinel'));
      return Promise.resolve(values.get(name));
    },
    set(name, value) {
      if (failWrite) return Promise.reject(new Error(value));
      values.set(name, value);
      return Promise.resolve();
    },
  };
  const slots = new Map([['api_key', { name: 'voice', store: 'fixture', open: () => backend }]]);
  const options = {
    config,
    origins: new Set([origin]),
    slots,
    snapshot: () => ({ slots }),
    now: () => now,
    audit: (data: SecretAudit) => {
      audits.push(data);
    },
  };
  const route = secretSettings(options);
  function request(method = 'GET', body?: BodyInit | null, headers: HeadersInit = {}) {
    return new Request(origin + '/settings/secrets', {
      method,
      ...(body === undefined ? {} : { body }),
      headers: {
        Host: 'localhost:7878',
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...Object.fromEntries(new Headers(headers)),
      },
    });
  }
  const list = (headers: HeadersInit = {}) =>
    new Request(origin + '/v1/settings/secrets', {
      headers: { Host: 'localhost:7878', ...Object.fromEntries(new Headers(headers)) },
    });
  return {
    options,
    route,
    request,
    list,
    values,
    audits,
    setTime: (time: number) => {
      now = time;
    },
    fail: (read: boolean, write: boolean) => {
      failRead = read;
      failWrite = write;
    },
  };
}
const form = (value = 'synthetic-sentinel', reference = 'api_key') =>
  new URLSearchParams({ reference, value });
function secure(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('referrer-policy')).toBe('same-origin');
  expect(response.headers.get('x-frame-options')).toBe('DENY');
  for (const directive of ["default-src 'none'", "form-action 'self'", "frame-ancestors 'none'"])
    expect(response.headers.get('content-security-policy')).toContain(directive);
}

test('all settings responses include security headers, forms never prefill and failures never echo', async () => {
  const f = fixture();
  const moved = (await f.route(f.request()))!;
  secure(moved, 303);
  expect(moved.headers.get('location')).toBe('/settings/api-keys');
  const written = (await f.route(f.request('POST', form()), 'peer'))!;
  secure(written, 200);
  expect(await written.text()).toContain(
    'Set. <time datetime="1970-01-01T00:00:00.000Z">1 January 1970 at 00:00 UTC</time>',
  );
  expect(f.audits).toEqual([{ name: 'voice', store: 'fixture', actor: 'local' }]);
  const listed = (await f.route(f.list(), '127.0.0.1'))!;
  secure(listed, 200);
  expect(await listed.json()).toEqual({
    keys: [{ reference: 'api_key', name: 'voice', store: 'fixture', set: true, writable: true }],
  });
  const foreign = (await f.route(f.list({ Host: 'foreign.example' })))!;
  secure(foreign, 403);
  expect(await foreign.json()).toEqual({ error: 'Settings access forbidden' });
  secure((await f.route(f.request('PUT')))!, 405);
  secure((await f.route(f.request('POST', form(), { Host: 'foreign.example' }), 'peer'))!, 403);
  secure(
    (await f.route(f.request('POST', '{}', { 'Content-Type': 'application/json' }), 'peer'))!,
    415,
  );
  secure((await f.route(f.request('POST', form('ok', 'unknown')), 'peer'))!, 400);
  secure((await f.route(f.request('POST', 'x'.repeat(16385)), 'peer'))!, 413);
  f.fail(false, true);
  const failed = (await f.route(f.request('POST', form()), 'peer'))!;
  secure(failed, 500);
  expect(await failed.text()).not.toContain('synthetic-sentinel');
  await f.route(f.request('POST', form()), 'peer');
  secure((await f.route(f.request('POST', form()), 'peer'))!, 429);
  f.fail(true, false);
  const unavailable = (await f.route(f.list()))!;
  secure(unavailable, 200);
  expect(await unavailable.clone().json()).toEqual({ keys: [] });
  expect(await unavailable.text()).not.toContain('synthetic-sentinel');
});

test('configuration alone controls access and forwarding headers confer no authority', async () => {
  for (const config of [
    {
      ...effectiveConfig([], false).values,
      auth: { mode: 'token' },
      server: { host: '127.0.0.1', port: 7878 },
    },
    {
      ...effectiveConfig([], false).values,
      auth: { mode: 'token' },
      server: { host: '0.0.0.0', port: 7878 },
    },
    { ...effectiveConfig([], false).values, server: { host: '0.0.0.0', port: 7878 } },
    {
      ...effectiveConfig([], false).values,
      server: { host: '127.0.0.1', port: 7878, public_url: origin },
    },
  ] as RuntimeConfig[]) {
    const f = fixture(config);
    secure(
      (await f.route(
        f.request('GET', undefined, { Authorization: 'Bearer fixture' }),
        '127.0.0.1',
      ))!,
      403,
    );
  }
  const f = fixture();
  for (const name of [
    'Forwarded',
    'X-Forwarded-For',
    'X-Forwarded-Host',
    'X-Forwarded-Proto',
    'X-Forwarded-Anything',
  ])
    secure((await f.route(f.request('POST', form(), { [name]: '127.0.0.1' }), 'peer'))!, 403);
  secure((await f.route(f.request('POST', form())))!, 403);
  expect(f.values.size).toBe(0);
});

test('POST requires exact Origin and Host before reading or rate limiting', async () => {
  const f = fixture();
  for (const bad of [undefined, 'null', 'https://foreign.example']) {
    for (let i = 0; i < 6; i++) {
      const request = f.request('POST', form());
      if (bad === undefined) request.headers.delete('origin');
      else request.headers.set('origin', bad);
      request.headers.set('referer', origin);
      request.headers.set('sec-fetch-site', 'same-origin');
      secure((await f.route(request, 'peer'))!, 403);
      expect(request.bodyUsed).toBe(false);
    }
  }
  const hostless = f.request('POST', form());
  hostless.headers.delete('host');
  secure((await f.route(hostless, 'peer'))!, 403);
  secure((await f.route(f.request('POST', form()), 'peer'))!, 200);
});

test('invalid bodies count per peer and global limit resets with a fake clock', async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++)
    secure((await f.route(f.request('POST', form('', 'unknown')), 'one'))!, 400);
  const blocked = f.request('POST', form());
  secure((await f.route(blocked, 'one'))!, 429);
  expect(blocked.bodyUsed).toBe(false);
  for (let i = 0; i < 14; i++)
    secure((await f.route(f.request('POST', form()), `peer-${i}`))!, 200);
  secure((await f.route(f.request('POST', form()), 'new-peer'))!, 429);
  f.setTime(60000);
  secure((await f.route(f.request('POST', form()), 'one'))!, 200);
});

test('form parsing rejects duplicates, unsupported fields, invalid UTF-8, large values and line breaks', async () => {
  const bodies: (BodyInit | null)[] = [
    null,
    '',
    'reference=api_key&value=a&value=b',
    'reference=api_key&value=a&extra=x',
    new Uint8Array([255]),
    form(''),
    form('x'.repeat(4097)),
    form('é'.repeat(2049)),
    form('x\n'),
    form('x\r'),
    form('x\ny'),
  ];
  for (const body of bodies) {
    const f = fixture();
    const response = (await f.route(f.request('POST', body), 'peer'))!;
    secure(response, 400);
    expect(await response.text()).toContain('<p>Invalid key form</p>');
    expect(f.values.size).toBe(0);
  }
  const f = fixture();
  secure((await f.route(f.request('POST', form('x'.repeat(4096))), 'peer'))!, 200);
  secure((await f.route(f.request('POST', form(), { 'Content-Length': '16385' }), 'peer'))!, 413);
  expect(await f.route(new Request(origin + '/elsewhere'))).toBeUndefined();
});

test('profile slots retain their selected store without fallback, env is read-only and names are escaped', async () => {
  const config = effectiveConfig([], false).values;
  const custom: SecretStore = {
    get: () => Promise.resolve('present'),
    set: () => Promise.resolve(),
  };
  const registry = liveRegistry();
  const profile = {
    ...config.profile,
    live: { adapters: { 'gpt-live': { secrets: { api_key: 'secret:voice' } } } },
    secret_store: 'fixture',
    credentials: { other: { name: 'other', store: 'fixture' } },
  };
  const options = { home: '.', registry: new Map([['fixture', custom]]) };
  const slots = secretSlots(profile, options, registry);
  expect(slots.get('live.gpt-live.api_key')!.open()).toBe(custom);
  expect(slots.get('live.gpt-live.api_key')!.name).toBe('voice');
  expect(slots.has('credentials.other')).toBe(false);
  expect(slots.get('live.gemini-live.api_key')!.name).toBe('GEMINI_API_KEY');
  profile.live.adapters['gpt-live'].secrets.api_key = 'env:VOICE';
  const env = secretSlots(profile, options, registry).get('live.gpt-live.api_key')!;
  expect(env.store).toBe('env');
  expect(env.name).toBe('VOICE');
  expect(secretSlots(config.profile, options, registry).get('live.gpt-live.api_key')!.name).toBe(
    'OPENAI_API_KEY',
  );
  const f = fixture();
  f.options.slots.set('api_key', { name: '<unsafe>', store: 'env', open: () => custom });
  const response = (await f.route(f.request('POST', form()), 'peer'))!;
  secure(response, 400);
  expect(await response.text()).toContain('<p>Environment store is read-only</p>');
  expect(await (await f.route(f.list()))!.json()).toEqual({
    keys: [{ reference: 'api_key', name: '<unsafe>', store: 'env', set: true, writable: false }],
  });
  f.options.slots.clear();
  expect(await (await f.route(f.list()))!.json()).toEqual({ keys: [] });
});

test('OIDC requires a valid browser session, uses its actor and ignores forwarded IPs for rate limits', async () => {
  const h = harness();
  const sessions = new BrowserSessions(h.db, { hash: (text) => text });
  const settings: OidcConfig = {
    issuer: 'https://identity.example',
    client_id: 'fixture',
    allowed_users: [{ claim: 'sub', value: 'owner' }],
  };
  const config = effectiveConfig([], false).values;
  const auth = new BrowserAuth(
    settings,
    origin,
    {
      now: () => 0,
      random: () => 'unused',
      after: () => () => {},
      begin: () => Promise.reject(new Error('unused')),
      complete: () => Promise.reject(new Error('unused')),
    },
    sessions,
  );
  const f = fixture({ ...config, auth: { mode: 'oidc', oidc: settings } });
  const route = secretSettings({ ...f.options, browserAuth: auth });
  try {
    secure((await route(f.request()))!, 401);
    secure(
      (await route(f.request('POST', form(), { Authorization: 'Bearer fixture' }), 'peer'))!,
      401,
    );
    sessions.put('test-session', {
      claim: 'sub',
      value: 'owner',
      context: JSON.stringify([settings.issuer, settings.client_id]),
      deadline: 100000,
      expires: 100000,
    });
    const headers = { Cookie: '__Host-ovh-session=test-session' };
    secure((await route(f.list(headers)))!, 200);
    secure((await route(f.request('GET', undefined, headers)))!, 303);
    for (let i = 0; i < 5; i++)
      secure(
        (await route(
          f.request('POST', form(), { ...headers, 'X-Forwarded-For': `fake-${i}` }),
          'same-proxy',
        ))!,
        200,
      );
    secure((await route(f.request('POST', form(), headers), 'same-proxy'))!, 429);
    expect(f.audits[0]!.actor).toBe('sub:owner');
    const fallback = secretSettings(f.options);
    secure((await fallback(f.request()))!, 403);
  } finally {
    auth.close();
    h.store.close();
  }
});
