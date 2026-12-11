import type { Snapshot } from '@ovh/core/contracts';
import { expect, test } from 'bun:test';
import { BrowserSessions, Tokens, effectiveConfig } from '@ovh/core';
import { BrowserAuth } from '../../packages/server/src/ingress/browser-auth';
import { api } from '../../packages/server/src/ingress/api';
import { harness } from './helpers';

function fixture() {
  const { db, store } = harness();
  let now = 0;
  let sequence = 0;
  const origin = 'https://example.org';
  const auth = new BrowserAuth(
    {
      issuer: origin,
      client_id: 'test-client',
      allowed_users: [{ claim: 'sub', value: 'allowed' }],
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
      complete: () => Promise.resolve({ sub: 'allowed' }),
    },
    new BrowserSessions(db, { hash: (value) => `digest:${value}` }),
  );
  const request = (path: string, cookie = '') =>
    new Request(origin + path, { headers: { Host: 'example.org', Cookie: cookie } });
  return {
    auth,
    db,
    request,
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test('login capacity is bounded, expired attempts release capacity and expired callbacks never create sessions', async () => {
  const f = fixture();
  try {
    const first = await f.auth.route(f.request('/auth/login'));
    for (let i = 1; i < 128; i++)
      expect((await f.auth.route(f.request('/auth/login')))?.status).toBe(303);
    expect((await f.auth.route(f.request('/auth/login')))?.status).toBe(429);
    f.advance(300001);
    expect(
      (await f.auth.route(f.request('/auth/callback', first!.headers.get('set-cookie')!)))?.status,
    ).toBe(403);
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

test('cookie readers enforce the audio host and origin boundary and close on logout', async () => {
  const f = fixture();
  const login = await f.auth.route(f.request('/auth/login'));
  const callback = await f.auth.route(
    f.request('/auth/callback', login!.headers.get('set-cookie')!),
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
    f.request('/auth/callback', login!.headers.get('set-cookie')!),
  );
  const cookie = callback!.headers.get('set-cookie')!.split(';')[0]!;
  const tokens = new Tokens(f.db, { hash: (value) => value });
  const route = api({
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
    new Request('https://example.org/v1/session', {
      method: 'POST',
      headers: {
        Host: 'example.org',
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': 'create-another',
      },
    }),
  );
  expect(created.status).toBe(200);
  const claim = f.store.claimVoice(
    session.id,
    session.clientGen,
    { token: 'new-client', newStart: true },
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
