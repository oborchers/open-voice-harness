import type { OidcConfig, Snapshot } from '@ovh/core/contracts';
import { expect, test } from 'bun:test';
import { BrowserSessions, Tokens, effectiveConfig } from '@ovh/core';
import { BrowserAuth } from '../../packages/server/src/ingress/browser-auth';
import { api } from '../../packages/server/src/ingress/api';
import { harness } from './helpers';

function fixture(
  allowed: OidcConfig['allowed_users'] = [{ claim: 'sub', value: 'allowed' }],
  claims: Record<string, unknown> = { iss: 'https://example.org', sub: 'allowed' },
) {
  const { db, store, ids } = harness();
  let now = 0;
  let sequence = 0;
  const origin = 'https://example.org';
  const auth = new BrowserAuth(
    {
      issuer: origin,
      client_id: 'test-client',
      allowed_users: allowed,
    },
    origin,
    {
      random: () => `synthetic-${++sequence}`,
      now: () => now,
      after: () => () => {},
      begin: () =>
        Promise.resolve({
          url: `${origin}/provider`,
          transaction: {
            state: 'fixture-state',
            nonce: 'fixture-nonce',
            verifier: 'fixture-verifier',
          },
        }),
      complete: () => Promise.resolve(claims),
    },
    new BrowserSessions(db, { hash: (value) => `digest:${value}` }),
  );
  const request = (path: string, cookie = '') =>
    new Request(origin + path, { headers: { Host: 'example.org', Cookie: cookie } });
  return {
    auth,
    db,
    ids,
    request,
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test('a full sign-in queue replaces only its oldest transaction and expired callbacks fail', async () => {
  const f = fixture();
  try {
    const first = await f.auth.route(f.request('/auth/login'));
    const second = await f.auth.route(f.request('/auth/login'));
    for (let i = 2; i < 128; i++)
      expect((await f.auth.route(f.request('/auth/login')))?.status).toBe(303);
    const next = await f.auth.route(f.request('/auth/login'));
    expect(next?.status).toBe(303);
    const callback = (response: Response) =>
      f.auth.route(
        f.request('/auth/callback?state=fixture-state', response.headers.get('set-cookie')!),
      );
    expect((await callback(first!))?.status).toBe(403);
    expect((await callback(second!))?.status).toBe(303);
    f.advance(300001);
    expect((await callback(next!))?.status).toBe(403);
    expect((await f.auth.route(f.request('/auth/login')))?.status).toBe(303);
    expect(
      (
        await f.auth.route(
          new Request('https://example.org/auth/login', { headers: { Host: 'foreign.example' } }),
        )
      )?.status,
    ).toBe(403);
    expect(f.auth.authorize(f.request('/'))?.status).toBe(401);
  } finally {
    f.auth.close();
    f.store.close();
  }
});

test('sign-in returns to the settings page that started it', async () => {
  const f = fixture();
  try {
    const locationAfterSignIn = async (target: string) => {
      const login = await f.auth.route(
        f.request(`/auth/login?returnTo=${encodeURIComponent(target)}`),
      );
      const result = await f.auth.route(
        f.request('/auth/callback?state=fixture-state', login!.headers.get('set-cookie')!),
      );
      return result?.headers.get('location');
    };
    for (const path of ['/settings', '/settings/voice']) {
      const page = await f.auth.authorize(f.request(path))!.text();
      expect(page).toContain(`href="/auth/login?returnTo=${encodeURIComponent(path)}"`);
      expect(await locationAfterSignIn(path)).toBe(path);
    }
    const conversation = '/c/conv_01J8Z3Q4M5N6P7R8S9T0V1W2X3';
    const page = await f.auth.authorize(f.request(conversation))!.text();
    expect(page).toContain(`href="/auth/login?returnTo=${encodeURIComponent(conversation)}"`);
    expect(await locationAfterSignIn(conversation)).toBe(conversation);
    // Only a well-formed conversation ID is a place to return to.
    for (const target of [
      '/c/conv_01J8Z3Q4M5N6P7R8S9T0V1W2X',
      '/c/conv_01j8z3q4m5n6p7r8s9t0v1w2x3',
      '/c/conv_01J8Z3Q4M5N6P7R8S9T0V1W2X3/x',
      '/c/',
    ]) {
      expect(await locationAfterSignIn(target)).toBe('/');
      expect(await f.auth.authorize(f.request(target))!.text()).not.toContain('returnTo=');
    }
    expect(await locationAfterSignIn('/c/%2e%2e')).toBe('/');
    expect(await locationAfterSignIn('https://example.net/settings')).toBe('/');
    expect(await locationAfterSignIn('/auth/session')).toBe('/');
  } finally {
    f.auth.close();
    f.store.close();
  }
});

test('cookie readers enforce the audio host and origin boundary and close on logout', async () => {
  const f = fixture();
  const login = await f.auth.route(f.request('/auth/login'));
  const callback = await f.auth.route(
    f.request('/auth/callback?state=fixture-state', login!.headers.get('set-cookie')!),
  );
  const cookie = callback!.headers.get('set-cookie')!.split(';')[0]!;
  for (const path of ['/v1/session', '/v1/events']) {
    const request = (headers: Record<string, string>) =>
      new Request(`https://example.org${path}`, {
        headers: { Host: 'example.org', Cookie: cookie, ...headers },
      });
    expect(f.auth.authorize(request({ Origin: 'https://example.org' }))).toBeUndefined();
    expect(f.auth.authorize(request({ 'Sec-Fetch-Site': 'same-origin' }))).toBeUndefined();
    expect(f.auth.authorize(request({}))?.status).toBe(403);
    expect(f.auth.authorize(request({ Origin: 'https://foreign.example' }))?.status).toBe(403);
    expect(
      f.auth.authorize(request({ Host: 'foreign.example', Origin: 'https://example.org' }))?.status,
    ).toBe(403);
    expect(f.auth.authorize(request({ 'Sec-Fetch-Site': 'cross-site' }))?.status).toBe(403);
  }
  let expired = 0;
  const unwatch = f.auth.watch(f.request('/v1/events', cookie), () => {
    expired++;
  });
  await f.auth.route(
    new Request('https://example.org/auth/logout', {
      method: 'POST',
      headers: { Host: 'example.org', Cookie: cookie, Origin: 'https://example.org' },
    }),
  );
  expect(expired).toBe(1);
  unwatch();
  expect(
    f.auth.authorize(
      new Request('https://example.org/v1/session', {
        headers: { Host: 'example.org', Cookie: cookie, Origin: 'https://example.org' },
      }),
    )?.status,
  ).toBe(401);
  f.auth.close();
  f.store.close();
});

test('cookie snapshot and SSE stay bound to the audio session and never expose another session', async () => {
  const f = fixture();
  const session = f.store.resume('/project');
  const foreign = f.store.create('/foreign');
  f.store.recordEvent(foreign.id, 'private', { text: 'foreign content' });
  f.store.recordEvent(session.id, 'live.transcript', { text: 'own transcript' });
  const login = await f.auth.route(f.request('/auth/login'));
  const callback = await f.auth.route(
    f.request('/auth/callback?state=fixture-state', login!.headers.get('set-cookie')!),
  );
  const cookie = callback!.headers.get('set-cookie')!.split(';')[0]!;
  const tokens = new Tokens(f.db, { hash: (value) => value }, f.ids);
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store: f.store,
    sessionId: session.id,
    tokens,
    browserAuth: f.auth,
    config: effectiveConfig([], false),
    origins: new Set(['https://example.org']),
    openapi: {},
  });
  const request = (path: string) =>
    new Request(`https://example.org${path}`, {
      headers: { Host: 'example.org', Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' },
    });
  const token = 'synthetic'.repeat(8);
  tokens.register(token, 'test-agent');
  const created = await route(
    new Request('https://example.org/v1/conversations', {
      method: 'POST',
      headers: {
        Host: 'example.org',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': 'create-another',
      },
    }),
  );
  expect(created.status).toBe(403);
  const claim = f.store.claimVoice(
    session.id,
    session.clientGen,
    { token: 'new-client', callId: 'call-new-client', newStart: true },
    { hash: (value) => value },
  );
  expect(claim.session.id).toBe(session.id);
  const snapshot = await route(request(`/v1/session?sessionId=${foreign.id}`));
  expect(((await snapshot.json()) as Snapshot).session.id).toBe(session.id);
  expect((await route(f.request('/v1/session'))).status).toBe(403);
  const response = await route(request(`/v1/events?after=0&sessionId=${foreign.id}`));
  const reader = response.body!.getReader();
  await reader.read();
  let received = '';
  for (const event of f.store.events(0).filter((entry) => entry.sessionId === session.id)) {
    received += new TextDecoder().decode((await reader.read()).value);
    expect(event.sessionId).toBe(session.id);
  }
  expect(received).toContain('own transcript');
  expect(received).not.toContain('foreign content');
  await reader.cancel();
  f.auth.close();
  f.store.close();
});

test('conversation reads and mutations require browser authentication and same Origin, with selection-following SSE', async () => {
  const f = fixture();
  const initial = f.store.resume('/project');
  let selected = initial.id;
  const login = await f.auth.route(f.request('/auth/login'));
  const callback = await f.auth.route(
    f.request('/auth/callback?state=fixture-state', login!.headers.get('set-cookie')!),
  );
  const cookie = callback!.headers.get('set-cookie')!.split(';')[0]!;
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store: f.store,
    tokens: new Tokens(f.db, { hash: (s) => s }, f.ids),
    sessionId: initial.id,
    config: effectiveConfig([], false),
    browserAuth: f.auth,
    origins: new Set(['https://example.org']),
    openapi: {},
    conversations: {
      current: () => selected,
      callRunning: () => false,
      select: (id) => {
        selected = id;
        f.store.conversations.select('/project', id);
        f.store.recordEvent(id, 'conversation.selected', {});
      },
      remove: () => {},
    },
  });
  const request = (
    path: string,
    method = 'GET',
    origin = 'https://example.org',
    authenticated = true,
  ) =>
    route(
      new Request('https://example.org' + path, {
        method,
        headers: {
          Host: 'example.org',
          ...(authenticated ? { Cookie: cookie } : {}),
          Origin: origin,
          'Idempotency-Key': 'browser',
        },
      }),
    );
  expect((await request('/v1/conversations', 'GET', 'https://example.org', false)).status).toBe(
    401,
  );
  expect((await request('/v1/conversations', 'POST', 'https://foreign.example')).status).toBe(403);
  expect((await request('/v1/conversations')).status).toBe(200);
  const response = await request('/v1/events?after=0');
  const reader = response.body!.getReader();
  await reader.read();
  for (const event of f.store.events(0).filter((event) => event.sessionId === initial.id)) {
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(`id: ${event.seq}`);
  }
  const created = await request('/v1/conversations', 'POST');
  expect(created.status).toBe(200);
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  const changed = (await next()) + (await next()) + (await next());
  expect(changed).toContain('conversation.selected');
  expect(changed).toContain('conversations.changed');
  f.store.transcript(selected, {
    role: 'user',
    text: 'Selected transcript',
    origin: 'voice',
    hearing: 'received',
  });
  const transcript = new TextDecoder().decode((await reader.read()).value);
  expect(transcript).toContain('conversation.transcript');
  expect(transcript).toContain('Selected transcript');
  // The first message names the conversation in the list.
  expect(await next()).toContain('conversations.changed');
  const foreign = f.store.create('/foreign');
  f.store.transcript(foreign.id, {
    role: 'user',
    text: 'Foreign content',
    origin: 'voice',
    hearing: 'received',
  });
  f.store.recordEvent(selected, 'agent.status', { state: 'running' });
  const agent = new TextDecoder().decode((await reader.read()).value);
  expect(agent).toContain('agent.status');
  expect(agent).not.toContain('Foreign content');
  expect(((await (await request('/v1/session')).json()) as Snapshot).session.id).toBe(selected);
  expect(
    (await request(`/v1/conversations/conv_${selected.slice(4)}/resume`, 'POST', '')).status,
  ).toBe(403);
  expect((await request(`/v1/conversations/conv_${selected.slice(4)}`, 'DELETE', '')).status).toBe(
    403,
  );
  f.advance(604800001);
  expect((await request('/v1/conversations')).status).toBe(401);
  await reader.cancel();
  f.auth.close();
  f.store.close();
});

test('API sign-in failures are JSON while normal page requests remain HTML', async () => {
  const f = fixture();
  try {
    for (const path of ['/v1/session', '/v1/events', '/v1/conversations', '/v1/audio']) {
      for (const trusted of [true, false]) {
        const response = f.auth.authorize(
          new Request('https://example.org' + path, {
            headers: { Host: 'example.org', ...(trusted ? { Origin: 'https://example.org' } : {}) },
          }),
        )!;
        expect(response.status).toBe(trusted ? 401 : 403);
        expect(response.headers.get('content-type')).toContain('application/json');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({
          error: trusted ? 'Sign-in required' : 'Forbidden',
        });
      }
    }
    const page = f.auth.authorize(f.request('/'))!;
    expect(page.status).toBe(401);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('href="/auth/login"');
    const stale = f.auth.authorize(f.request('/', '__Host-ovh-session=gone'))!;
    expect(await stale.text()).toContain('<h1>Sign-in expired</h1>');
    const callback = await f.auth.route(f.request('/auth/callback?state=unknown'));
    expect(await callback!.text()).toContain('This sign-in attempt is no longer valid.');
  } finally {
    f.auth.close();
    f.store.close();
  }
});

test('legacy email login requires a verified address from the configured issuer', async () => {
  const address = 'operator@example.test';
  for (const [claims, status] of [
    [{ iss: 'https://example.org', email_verified: true }, 303],
    [{ iss: 'https://example.org', email_verified: false }, 403],
    [{ iss: 'https://foreign.example', email_verified: true }, 403],
    [{ email_verified: true }, 403],
  ] as const) {
    const f = fixture([{ claim: 'email', value: address }], {
      ...claims,
      email: address.toUpperCase(),
      sub: 'operator',
    });
    try {
      const login = await f.auth.route(f.request('/auth/login'));
      const response = await f.auth.route(
        f.request('/auth/callback?state=fixture-state', login!.headers.get('set-cookie')!),
      );
      expect(response!.status).toBe(status);
    } finally {
      f.auth.close();
      f.store.close();
    }
  }
});

test('a configured subject takes precedence over a matching legacy email', async () => {
  const address = 'operator@example.test';
  const f = fixture(
    [
      { claim: 'email', value: address },
      { claim: 'sub', value: 'operator' },
    ],
    { iss: 'https://example.org', email: address, email_verified: true, sub: 'operator' },
  );
  try {
    const login = await f.auth.route(f.request('/auth/login'));
    const response = await f.auth.route(
      f.request('/auth/callback?state=fixture-state', login!.headers.get('set-cookie')!),
    );
    expect(f.auth.actor(f.request('/', response!.headers.get('set-cookie')!))).toBe('sub:operator');
  } finally {
    f.auth.close();
    f.store.close();
  }
});
