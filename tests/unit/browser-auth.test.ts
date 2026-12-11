import { expect, test } from 'bun:test';
import { BrowserSessions } from '@ovh/core';
import { BrowserAuth } from '../../packages/server/src/ingress/browser-auth';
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
