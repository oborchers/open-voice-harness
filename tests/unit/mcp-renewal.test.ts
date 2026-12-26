import { expect, test } from 'bun:test';
import type { Digest, JsonValue, McpRuntime } from '@ovh/core/contracts';
import { McpOAuth } from '../../packages/tools/src/mcp-oauth';

const digest: Digest = { hash: (text) => text };
const resource = 'https://tools.example.test/mcp';
const lifetime = 900;
const due = 601_000;

const tokens = (name: string, expiresIn: number | null = lifetime) => ({
  access_token: name,
  refresh_token: `${name}-refresh`,
  token_type: 'Bearer',
  issuer: 'https://tools.example.test',
  ...(expiresIn === null ? {} : { expires_in: expiresIn }),
});

/** One server with a sign-in of 15 minutes, issued at time zero. */
function fixture(issued = tokens('first')) {
  const state = {
    now: 0,
    grant: {
      resource,
      client: { client_id: 'fixture-client' },
      tokens: issued,
      ...(issued.expires_in === undefined ? {} : { expiresAt: issued.expires_in * 1000 }),
    } as JsonValue,
    sent: [] as (string | null)[],
    refreshes: 0,
    answer: (): Response | Promise<Response> => Response.json(tokens('second')),
    /** Answers a request to the server, by the access it carries. */
    server: (_access: string): number => 204,
  };
  const runtime: McpRuntime = {
    cwd: '/',
    digest,
    scheduler: { after: () => () => {} },
    now: () => state.now,
    nonce: () => 'fixture-state',
    environment: () => ({}),
    readGrant: () => structuredClone(state.grant),
    writeGrant: (_server, value) => {
      state.grant = structuredClone(value);
    },
    withGrantLock: (_server, _signal, work) => work(),
    callback: () => {
      throw new Error('Unexpected browser login');
    },
    fetch: async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/token') {
        state.refreshes++;
        return state.answer();
      }
      if (path !== '/mcp') return new Response(null, { status: 404 });
      const access = new Headers(init?.headers).get('Authorization');
      if (access === null) return new Response(null, { status: 401 });
      state.sent.push(access);
      return new Response(null, { status: state.server(access.slice('Bearer '.length)) });
    },
  };
  const source = {
    name: 'private',
    source: 'global' as const,
    config: { transport: 'http' as const, url: resource, oauth: true },
  };
  const provider = new McpOAuth(source, runtime);
  const call = async (method = 'POST') => (await provider.fetch(resource, { method })).status;
  return { state, provider, call };
}

// The renewal runs beside the request. Nothing in this fixture waits on a timer or the network.
const settle = () => Bun.sleep(5);
const stored = (grant: JsonValue) =>
  (grant as { tokens?: { access_token: string } }).tokens?.access_token;

test('a request in the last third of a lifetime renews beside it and goes on at once', async () => {
  const { state, call } = fixture();
  const gate = Promise.withResolvers<Response>();
  state.answer = () => gate.promise;
  state.now = 599_000;
  await call();
  await settle();
  expect(state.refreshes).toBe(0);
  state.now = due;
  expect(await Promise.all([call(), call()])).toEqual([204, 204]);
  await settle();
  expect(await call()).toBe(204);
  expect(state.sent).toEqual(Array<string>(4).fill('Bearer first'));
  expect(state.refreshes).toBe(1);
  gate.resolve(Response.json(tokens('second')));
  await settle();
  expect(state.grant).toMatchObject({ expiresAt: due + lifetime * 1000 });
  expect(stored(state.grant)).toBe('second');
  await call();
  expect(state.sent.at(-1)).toBe('Bearer second');
});

test('a replaced access that the server still accepts stays redacted', async () => {
  const { state, provider, call } = fixture();
  state.now = due;
  await call();
  await settle();
  expect(provider.redact('first second')).toBe('[credential] [credential]');
});

test('an access stays redacted across two renewals', async () => {
  const { state, provider, call } = fixture();
  state.now = due;
  await call();
  await settle();
  state.answer = () => Response.json(tokens('third'));
  state.now = due * 2;
  await call();
  await settle();
  await call();
  expect(stored(state.grant)).toBe('third');
  expect(provider.redact('first second third')).toBe('[credential] [credential] [credential]');
});

test('an access that only the repeat after a refusal carried stays redacted', async () => {
  const { state, provider, call } = fixture();
  state.server = (access) => (access === 'first' ? 401 : 204);
  await call();
  state.grant = {
    resource,
    client: { client_id: 'fixture-client' },
    tokens: tokens('third'),
  };
  expect(provider.adoptRenewal()).toBe(true);
  expect(provider.redact('first second third')).toBe('[credential] [credential] [credential]');
});

test('a renewal by another writer is taken over, a different sign-in is not', () => {
  const { state, provider } = fixture();
  const signIn = (name: string, accountId?: string) => ({
    resource,
    client: { client_id: 'fixture-client' },
    tokens: tokens(name),
    ...(accountId ? { accountId } : {}),
  });
  state.grant = signIn('second');
  expect(provider.adoptRenewal()).toBe(true);
  expect(provider.tokens()?.access_token).toBe('second');
  state.grant = signIn('other', 'another-account');
  expect(provider.adoptRenewal()).toBe(false);
  state.grant = { resource };
  expect(provider.adoptRenewal()).toBe(false);
  expect(provider.tokens()?.access_token).toBe('second');
});

test('without a lifetime, without use and after the expiry nothing is renewed ahead', async () => {
  const unknown = fixture(tokens('first', null));
  unknown.state.now = due;
  const listening = fixture();
  listening.state.now = due;
  const expired = fixture();
  expired.state.now = lifetime * 1000;
  await unknown.call();
  await listening.call('GET');
  await expired.call();
  await settle();
  expect([unknown, listening, expired].map(({ state }) => state.refreshes)).toEqual([0, 0, 0]);
});

test.each([
  ['a server error', () => new Response('down', { status: 503 })],
  ['a lost connection', () => Promise.reject(new Error('offline'))],
  ['a rate limit', () => Response.json({ error: 'too_many_requests' }, { status: 429 })],
])('%s keeps the current access and pauses before the next attempt', async (_name, outage) => {
  const { state, call } = fixture();
  state.answer = outage;
  state.now = due;
  expect(await call()).toBe(204);
  await settle();
  state.now = due + 29_000;
  expect(await call()).toBe(204);
  await settle();
  expect(state.refreshes).toBe(1);
  expect(stored(state.grant)).toBe('first');
  state.answer = () => Response.json(tokens('second'));
  state.now = due + 30_000;
  expect(await call()).toBe(204);
  await settle();
  expect(state.refreshes).toBe(2);
  expect(stored(state.grant)).toBe('second');
});

test('a refused renewal keeps the sign-in that another writer stored meanwhile', async () => {
  const { state, call } = fixture();
  const winner = {
    resource,
    client: { client_id: 'fixture-client' },
    tokens: tokens('winner'),
    expiresAt: due + lifetime * 1000,
  };
  state.answer = () => {
    state.grant = structuredClone(winner);
    return Response.json({ error: 'invalid_grant' }, { status: 400 });
  };
  state.now = due;
  await call();
  await settle();
  expect(state.grant).toEqual(winner);
  expect(state.refreshes).toBe(1);
});

test('the same race after a refusal of the server answers with the newer access', async () => {
  const { state, call } = fixture();
  state.server = (access) => (access === 'winner' ? 204 : 401);
  state.answer = () => {
    state.grant = {
      resource,
      client: { client_id: 'fixture-client' },
      tokens: tokens('winner'),
    };
    return Response.json({ error: 'invalid_grant' }, { status: 400 });
  };
  expect(await call()).toBe(204);
  expect(state.sent).toEqual(['Bearer first', 'Bearer winner']);
  expect(stored(state.grant)).toBe('winner');
});

test('a refused renewal without a newer sign-in signs out', async () => {
  const { state, provider, call } = fixture();
  state.answer = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  state.now = due;
  expect(await call()).toBe(204);
  await settle();
  expect(stored(state.grant)).toBeUndefined();
  expect(provider.grantStatus().signedIn).toBe(false);
});
