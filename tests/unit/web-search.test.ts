import { validateSecretName } from '../../packages/server/src/platform/secrets';
import { expect, test } from 'bun:test';
import type { SearchConfig } from '@ovh/core/contracts';
import { searchResults, searchWeb, validateSearchConfig } from '@ovh/live';
import type { SearchHttp } from '@ovh/core/contracts';
import { fetchPage } from '../../packages/server/src/platform/tool-web';
import type { WebNetwork } from '../../packages/server/src/platform/tool-web';
import { searchHandler } from '../../packages/server/src/bootstrap/search';
import { effectiveConfig } from '@ovh/core';
import { searchSecrets } from '../../packages/server/src/bootstrap/secrets';
import { harness } from './helpers';
import { rejects as rejected } from '../rejections';

const rejects = (run: () => Promise<unknown>, message: string) => rejected(run(), message);

const profile = effectiveConfig([], false).values.profile;
const searchKey = (get: () => Promise<string | undefined>) =>
  searchSecrets(
    {
      ...profile,
      tools: { search: { provider: 'brave', api_key: 'secret:search', secret_store: 'fake' } },
    },
    { home: '/unused', registry: new Map([['fake', { get, set: () => Promise.resolve() }]]) },
  ).resolve;
const secret = searchKey(() => Promise.resolve('fixture-key'));
const signal = () => new AbortController().signal;
const result = { title: 'Result', url: 'https://example.org/', snippet: 'Summary' };

for (const provider of ['brave', 'tavily', 'exa', 'searxng'] as const) {
  test(`${provider} uses documented requests and returns only search metadata`, async () => {
    const receipts: unknown[] = [];
    const http: SearchHttp = (url, init) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      if (provider === 'brave') {
        expect(url.origin).toBe('https://api.search.brave.com');
        expect(url.searchParams.get('q')).toBe('search words');
        expect(url.searchParams.get('count')).toBe('1');
        expect(new Headers(init.headers).get('X-Subscription-Token')).toBe('fixture-key');
        return Promise.resolve(
          Response.json({
            web: { results: [{ ...result, description: 'Summary', raw: 'discard' }] },
          }),
        );
      }
      if (provider === 'searxng') {
        expect(url.href).toContain('http://localhost:8888/instance/search?');
        expect(url.searchParams.get('format')).toBe('json');
        expect(init.headers).toBeUndefined();
      } else {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        expect(init.method).toBe('POST');
        expect(body['query']).toBe('search words');
        if (provider === 'tavily') {
          expect(url.href).toBe('https://api.tavily.com/search');
          expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture-key');
          expect(body).toMatchObject({
            max_results: 1,
            include_raw_content: false,
            include_answer: false,
            search_depth: 'basic',
            include_usage: true,
          });
        } else {
          expect(url.href).toBe('https://api.exa.ai/search');
          expect(new Headers(init.headers).get('x-api-key')).toBe('fixture-key');
          expect(body).toMatchObject({
            numResults: 1,
            contents: { highlights: true },
          });
        }
      }
      return Promise.resolve(
        Response.json({
          ...(provider === 'exa' ? { costDollars: { total: 0.007 } } : {}),
          ...(provider === 'tavily' ? { usage: { credits: 1 } } : {}),
          results: [
            {
              ...result,
              content: 'Summary',
              highlights: ['Summary', 2],
              text: 'full page must not escape',
            },
            result,
          ],
        }),
      );
    };
    const response = await searchWeb(
      {
        provider,
        api_key: 'secret:search',
        secret_store: 'fake',
        base_url: 'http://localhost:8888/instance',
      },
      { query: 'search words', count: 1 },
      {
        secret,
        http,
        dispatched: () => (usage) => {
          receipts.push(usage);
        },
      },
      signal(),
    );
    expect(response).toEqual({ provider, results: [result] });
    expect(receipts).toEqual([
      provider === 'exa'
        ? { usd: 0.007, estimated: true }
        : provider === 'tavily'
          ? { credits: 1 }
          : undefined,
    ]);
  });
}

test('MCP maps configured arguments and projects only normalized search metadata', async () => {
  const config: SearchConfig = {
    provider: 'mcp',
    mcp_query_argument: 'q',
    mcp_count_argument: 'limit',
  };
  const response = await searchWeb(
    config,
    { query: 'find it' },
    {
      secret,
      mcp: (input, abort) => {
        expect(input).toEqual({ q: 'find it', limit: 5 });
        expect(abort.aborted).toBe(false);
        return Promise.resolve({ results: [{ ...result, text: 'discard' }] });
      },
    },
    signal(),
  );
  expect(response).toEqual({ provider: 'mcp', results: [result] });
  await rejects(() => searchWeb(config, { query: 'x' }, { secret }, signal()), 'unavailable');
  await rejects(
    () =>
      searchWeb(
        config,
        { query: 'x' },
        { secret, mcp: () => Promise.resolve({ status: 'failed' }) },
        signal(),
      ),
    'failed',
  );
  expect(
    await searchWeb(
      { provider: 'mcp' },
      { query: 'x' },
      {
        secret,
        mcp: (input) => {
          expect(input).toEqual({ query: 'x' });
          return Promise.resolve({ results: [] });
        },
      },
      signal(),
    ),
  ).toEqual({ provider: 'mcp', results: [] });
});

test('search credentials and provider failures stay bounded and do not expose secrets', async () => {
  const config: SearchConfig = {
    provider: 'brave',
    api_key: 'secret:search',
    secret_store: 'fake',
  };
  await rejects(
    () =>
      searchWeb(
        { provider: 'brave' },
        { query: 'x' },
        {
          secret: searchSecrets(
            { ...profile, tools: { search: { provider: 'brave' } } },
            { home: '.' },
          ).resolve,
        },
        signal(),
      ),
    'reference required',
  );
  for (const get of [
    () => Promise.resolve(undefined),
    () => Promise.reject(new Error('fixture-key')),
  ]) {
    await rejects(
      () => searchWeb(config, { query: 'x' }, { secret: searchKey(get) }, signal()),
      'Credential unavailable for search.brave.api_key',
    );
  }
  for (const http of [
    () => Promise.resolve(new Response('fixture-key', { status: 401 })),
    () => Promise.reject(new Error('fixture-key')),
    () => Promise.resolve(new Response('invalid json')),
  ])
    await rejects(
      () => searchWeb(config, { query: 'x' }, { secret, http }, signal()),
      'Search provider brave unavailable',
    );
  await rejects(
    () =>
      searchWeb(
        config,
        { query: 'x' },
        { secret, http: () => Promise.resolve(Response.json({})) },
        signal(),
      ),
    'Invalid search response',
  );
  await rejects(
    () => searchWeb({ provider: 'searxng' }, { query: 'x' }, { secret }, signal()),
    'base_url required',
  );
  await rejects(
    () =>
      searchWeb(
        { provider: 'searxng', base_url: 'file:///path' },
        { query: 'x' },
        { secret },
        signal(),
      ),
    'Invalid SearXNG',
  );
  const abort = new AbortController();
  abort.abort(new Error('stopped'));
  await rejects(() => searchWeb(config, { query: 'x' }, { secret }, abort.signal), 'stopped');
});

test('normalization rejects non-web links and keeps full snippets and discards unrelated provider fields', () => {
  expect(
    searchResults(
      [{ ...result, title: 'a'.repeat(600), snippet: 'b'.repeat(1500), raw: 'discard' }],
      5,
    )[0],
  ).toEqual({ title: 'a'.repeat(600), url: result.url, snippet: 'b'.repeat(1500) });
  expect(searchResults([{ url: result.url }], 5)).toEqual([
    { url: result.url, title: '', snippet: '' },
  ]);
  expect(() => searchResults({}, 5)).toThrow('Invalid search results');
  for (const url of ['file:///tmp/x', 'https://user:pass@example.org'])
    expect(searchResults([{ url }], 5)).toEqual([]);
  expect(searchResults([null, { url: 'broken' }, result], 1)).toEqual([result]);
});

test('session limit reserves parallel attempts, survives handler recreation and isolates sessions', async () => {
  const h = harness();
  const sessionId = h.store.create('/test').id;
  const config: SearchConfig = { provider: 'mcp', max_calls_per_session: 1 };
  let calls = 0;
  const ports = {
    secret,
    mcp: () => {
      calls++;
      return Promise.resolve({ results: [] });
    },
  };
  const run = searchHandler(config, { store: h.store, sessionId }, ports, 1000);
  const settled = await Promise.allSettled([
    run({ query: 'one' }),
    run({ query: 'two' }, signal()),
  ]);
  expect(settled.map((value) => value.status)).toEqual(['fulfilled', 'rejected']);
  expect(calls).toBe(1);
  const resumed = searchHandler(config, { store: h.store, sessionId }, ports, 1000);
  await rejects(() => resumed({ query: 'three' }), 'Session search limit');
  const unlimited = searchHandler({ provider: 'mcp' }, { store: h.store, sessionId }, ports, 1000);
  await unlimited({ query: 'four' });
  const another = searchHandler(
    config,
    { store: h.store, sessionId: h.store.create('/other').id },
    ports,
    1000,
  );
  await another({ query: 'five' });
  expect(calls).toBe(3);
  h.store.close();
});

test('web_fetch checks profile domains before DNS and every redirect, with deny precedence', async () => {
  let dns = 0,
    requests = 0;
  const network: WebNetwork = {
    addresses: () => {
      dns++;
      return Promise.resolve(['93.184.216.34']);
    },
    fetch: () => {
      requests++;
      return Promise.resolve(
        new Response('', { status: 302, headers: { location: 'https://blocked.example.org' } }),
      );
    },
  };
  const input = {
    url: 'https://safe.example.org/',
    bytes: 1024,
    timeout: 1000,
    signal: signal(),
    domains: { allowed_domains: ['*.example.org'], blocked_domains: ['blocked.example.org'] },
  };
  await rejects(() => fetchPage(input, network), 'domain is blocked');
  expect(requests).toBe(1);
  expect(dns).toBe(1);
  for (const url of [
    'https://example.org',
    'https://evil.org',
    'https://blocked.example.org',
    'https://example.org.evil.org',
  ])
    await rejects(() => fetchPage({ ...input, url }, network), 'domain is blocked');
  expect(dns).toBe(1);
  const allow: WebNetwork = { ...network, fetch: () => Promise.resolve(new Response('page')) };
  expect(
    await fetchPage(
      { ...input, url: 'https://EXAMPLE.ORG./', domains: { allowed_domains: ['example.org'] } },
      allow,
    ),
  ).toMatchObject({ text: 'page' });
  await rejects(
    () => fetchPage({ ...input, domains: { allowed_domains: [] } }, allow),
    'domain is blocked',
  );
});

test('MCP accepts ok and absent status while HTTP response bytes are bounded', async () => {
  for (const status of ['ok', 'succeeded', undefined]) {
    expect(
      await searchWeb(
        { provider: 'mcp' },
        { query: 'x' },
        {
          secret,
          mcp: () => Promise.resolve({ ...(status ? { status } : {}), results: [result] }),
        },
        signal(),
      ),
    ).toMatchObject({ results: [result] });
  }
  for (const provider of ['brave', 'tavily', 'exa'] as const) {
    expect(() => validateSearchConfig({ provider }, validateSecretName)).toThrow(
      'credential reference',
    );
    expect(() =>
      validateSearchConfig({ provider, api_key: 'literal' }, validateSecretName),
    ).toThrow('credential reference');
    validateSearchConfig({ provider, api_key: 'secret:search' }, validateSecretName);
  }
  validateSearchConfig(undefined, validateSecretName);
  validateSearchConfig({ provider: 'searxng' }, validateSecretName);
  const config: SearchConfig = {
    provider: 'searxng',
    base_url: 'http://localhost:8888',
    response_bytes: 1024,
  };
  const oversized = () => Promise.resolve(new Response('x'.repeat(1025)));
  await rejects(
    () => searchWeb(config, { query: 'x' }, { secret, http: oversized }, signal()),
    'provider searxng unavailable',
  );
  await rejects(
    () =>
      searchWeb(
        config,
        { query: 'x' },
        { secret, http: () => Promise.resolve(new Response()) },
        signal(),
      ),
    'provider searxng unavailable',
  );
});
