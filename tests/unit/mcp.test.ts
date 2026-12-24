import { expect, test } from 'bun:test';
import fc from 'fast-check';
import { importCodex, qualifiedMcpName } from '@ovh/tools';
import { parseMcp } from '@ovh/core';
import type { Digest, JsonValue, McpRuntime, McpSource } from '@ovh/core/contracts';
import { McpOAuth } from '../../packages/tools/src/mcp-oauth';

// A deterministic injected hash keeps this unit suite independent of host crypto.
const digest: Digest = {
  hash: (text) => {
    let hash = 2166136261;
    for (const character of text) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0').repeat(8);
  },
};

test('qualified names remain legal, bounded and stable for arbitrary server/tool names', () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }), (server, tool) => {
      const name = qualifiedMcpName(server, tool, digest);
      expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      expect(qualifiedMcpName(server, tool, digest)).toBe(name);
    }),
  );
  expect(qualifiedMcpName('first', 'echo', digest)).toBe('first__echo');
  expect(qualifiedMcpName('first', 'echo', digest)).not.toBe(
    qualifiedMcpName('second', 'echo', digest),
  );
  expect(qualifiedMcpName('a.b', 'echo', digest)).not.toBe(qualifiedMcpName('a_b', 'echo', digest));
  expect(qualifiedMcpName('a', 'b__c', digest)).not.toBe(qualifiedMcpName('a__b', 'c', digest));
  const encoded = qualifiedMcpName('a.b', 'echo', digest);
  expect(encoded).not.toBe(qualifiedMcpName('a_b', encoded.slice(5), digest));
  expect(qualifiedMcpName('a_', 'b', digest)).not.toBe(qualifiedMcpName('a', '_b', digest));
  const longName = qualifiedMcpName('a'.repeat(80), 'b', digest);
  expect(longName).toHaveLength(64);
  // Truncation must keep the encoded namespace disjoint from ordinary names.
  const suffix = longName.slice(-20);
  expect(longName).not.toBe(qualifiedMcpName('a'.repeat(42), suffix, digest));
});

test('Codex parser preserves environment references and reports unsupported or invalid fields without their values', () => {
  for (const value of [undefined, null, [], {}, { irrelevant: true }])
    expect(importCodex(value).servers).toEqual([]);
  expect(importCodex({ mcp_servers: false }).diagnostics).toEqual(['Codex: invalid mcp_servers']);
  const imported = importCodex({
    mcp_servers: {
      stdio: {
        command: 'server',
        args: ['one'],
        env_vars: ['TOKEN'],
        enabled_tools: ['one'],
        disabled_tools: ['two'],
      },
      http: { url: 'http://127.0.0.1/mcp', bearer_token_env_var: 'TOKEN' },
      disabled: { enabled: false, command: 'never' },
      unsupported: { command: 'unused', headers: { secret: 'DO_NOT_INCLUDE' } },
      scalar: 'invalid',
      badString: { command: 123 },
      badArray: { command: 'x', args: [123] },
      missing: {},
      badUrl: { url: false },
    },
  });
  expect(imported.servers).toHaveLength(2);
  expect(imported.servers[0]?.config).toMatchObject({ transport: 'stdio', env_vars: ['TOKEN'] });
  expect(imported.servers[1]?.config).toMatchObject({
    transport: 'http',
    bearer_token_env_var: 'TOKEN',
  });
  expect(imported.diagnostics).toHaveLength(6);
  expect(JSON.stringify(imported)).not.toContain('DO_NOT_INCLUDE');
  expect(
    parseMcp({
      config_version: 1,
      import_codex: true,
      servers: { sample: { transport: 'extension' } },
    }).servers?.['sample']?.transport,
  ).toBe('extension');
  expect(() => parseMcp({ config_version: 1, token: 'not-allowed' })).toThrow('Invalid MCP');
});

test('OAuth provider isolates resources, persists grant updates and invalidates expired credentials', () => {
  let grant: JsonValue | undefined;
  const runtime: McpRuntime = {
    cwd: '/',
    digest,
    scheduler: { after: () => () => {} },
    now: () => 0,
    nonce: () => 'fixture-state',
    environment: () => ({}),
    readGrant: () => grant,
    writeGrant: (_server, value) => {
      grant = JSON.parse(JSON.stringify(value)) as JsonValue;
    },
    withGrantLock: (_server, _signal, work) => work(),
    callback: () => ({ url: 'http://127.0.0.1:1234/callback', close() {} }),
    fetch: () => Promise.reject(new Error('No unit network')),
  };
  const source: McpSource = {
    name: 'private',
    source: 'global',
    config: {
      transport: 'http',
      url: 'http://127.0.0.1/mcp',
      oauth: true,
      oauth_client_id: 'static-id',
      oauth_redirect_uri: 'http://127.0.0.1:1234/callback',
    },
  };
  const provider = new McpOAuth(source, runtime);
  expect(() => provider.redirectToAuthorization(new URL('http://127.0.0.1/authorize'))).toThrow();
  expect(provider.clientInformation()).toEqual({ client_id: 'static-id' });
  expect(provider.redirectUrl).toContain('1234');
  expect(provider.state()).toBe('fixture-state');
  expect(() => provider.codeVerifier()).toThrow();
  provider.saveCodeVerifier('fixture-verifier');
  expect(provider.codeVerifier()).toBe('fixture-verifier');
  provider.saveClientInformation({
    client_id: 'registered-id',
    client_secret: 'fixture-client-secret',
    issuer: 'http://127.0.0.1',
  });
  expect(provider.clientInformation()).toEqual({ client_id: 'static-id' });
  provider.saveClientInformation({
    client_id: 'static-id',
    client_secret: 'fixture-client-secret',
  });
  expect(provider.clientInformation()).toMatchObject({ client_secret: 'fixture-client-secret' });
  provider.saveTokens({
    access_token: 'fixture-access',
    refresh_token: 'fixture-refresh',
    token_type: 'Bearer',
  });
  expect(
    provider.redact('fixture-access fixture-refresh fixture-client-secret fixture-verifier'),
  ).toBe('[credential] [credential] [credential] [credential]');
  provider.invalidateCredentials('tokens');
  expect(provider.tokens()).toBeUndefined();
  provider.invalidateCredentials('client');
  provider.invalidateCredentials('verifier');
  provider.invalidateCredentials('discovery');
  provider.invalidateCredentials('all');
  expect(provider.clientInformation()).toEqual({ client_id: 'static-id' });
  grant = [];
  expect(new McpOAuth(source, runtime).tokens()).toBeUndefined();
  grant = {
    resource: 'http://127.0.0.1/other',
    tokens: { access_token: 'wrong-resource', token_type: 'Bearer' },
  };
  expect(new McpOAuth(source, runtime).tokens()).toBeUndefined();
});

test('license inventory traverses the pinned SDK beyond its exported module-format manifest stub', async () => {
  const { productionLicenses } = await import('../../scripts/supply');
  expect(productionLicenses()).toBeGreaterThan(0);
});

test('agent execution values decode structured and textual MCP results without losing non-text content', async () => {
  const { mcpValue } = await import('../../packages/tools/src/mcp-limits');
  for (const value of [null, 1, 'text', [], { status: 'unavailable' }])
    expect(mcpValue(value)).toEqual(value);
  expect(mcpValue({ structuredContent: { state: 'accepted' }, content: [] })).toEqual({
    state: 'accepted',
  });
  expect(mcpValue({ content: [{ type: 'text', text: '{"state":"accepted"}' }] })).toEqual({
    state: 'accepted',
  });
  expect(mcpValue({ content: [{ type: 'text', text: 'plain text' }] })).toBe('plain text');
  expect(mcpValue({ isError: true, content: [{ type: 'text', text: 'external error' }] })).toEqual({
    status: 'failed',
    isError: true,
    content: [{ type: 'text', text: 'external error' }],
  });
  for (const content of [
    [],
    [null],
    [{}],
    [{ type: 'image', data: 'fixture' }],
    [
      { type: 'text', text: 'one' },
      { type: 'text', text: 'two' },
    ],
  ])
    expect(mcpValue({ content })).toEqual({ content });
});

test('MCP pages preserve JSON escapes, error markers and surrogate pairs', async () => {
  const { McpResults } = await import('../../packages/tools/src/mcp-limits');
  const results = new McpResults(() => 'result');
  const result = { isError: true, content: [{ type: 'text', text: 'ä😃'.repeat(50000) }] };
  const first = results.pack(result, 'mcp:fixture/tool') as ReturnType<typeof results.page>;
  expect(first).toMatchObject({ isError: true, resultId: 'result' });
  expect(results.resolve(first)).toEqual(result);
  expect(results.source(first.resultId)).toBe('mcp:fixture/tool');
  let output = first.output;
  let offset = first.nextOffset;
  while (offset !== null) {
    const page = results.page(first.resultId, offset);
    output += page.output;
    offset = page.nextOffset;
  }
  expect(JSON.parse(output)).toEqual(result);
  results.close();
  expect(() => results.page(first.resultId, 0)).toThrow('outside this session');
});

test('MCP result pages respect session storage capacity and evict the oldest reference', async () => {
  const { McpResults, mcpRetainedBytes } = await import('../../packages/tools/src/mcp-limits');
  let sequence = 0;
  const results = new McpResults(() => String(++sequence));
  const result = 'x'.repeat(mcpRetainedBytes / 16 - 2);
  const first = results.pack(result, 'mcp:first/tool') as ReturnType<typeof results.page>;
  for (let index = 0; index < 16; index++) results.pack(result, 'mcp:second/tool');
  expect(() => results.page(first.resultId, 0)).toThrow('outside this session');
  expect(results.resolve(first)).toEqual(first);
  expect(results.source(first.resultId)).toBe('mcp:result');
  expect(results.resolve(results.page('17', 0))).toBe(result);
  expect(() => results.pack('x'.repeat(mcpRetainedBytes), 'mcp:large/tool')).toThrow(
    'MCP result storage capacity',
  );
});

test('OAuth refresh reuses a grant rotated elsewhere and cannot restore a removed grant', async () => {
  const resource = 'https://tools.example.test/mcp';
  const client = { client_id: 'fixture-client' };
  const makeGrant = (token: string, refresh?: string) => ({
    resource,
    client,
    tokens: {
      access_token: token,
      token_type: 'Bearer',
      ...(refresh ? { refresh_token: refresh } : {}),
    },
  });
  const original = makeGrant('original', 'original-refresh');
  const rotated = makeGrant('rotated', 'rotated-refresh');
  let grant: JsonValue | undefined = original;
  let afterChallenge: JsonValue | undefined = rotated;
  const provider = () =>
    new McpOAuth(
      {
        name: 'private',
        source: 'global',
        config: { transport: 'http', url: resource, oauth: true },
      },
      {
        cwd: '/',
        digest,
        scheduler: { after: () => () => {} },
        now: () => 0,
        nonce: () => 'fixture-state',
        environment: () => ({}),
        readGrant: () => grant,
        writeGrant: () => {
          throw new Error('Refresh should not overwrite another process');
        },
        withGrantLock: (_server, _signal, work) => work(),
        callback: () => {
          throw new Error('Unexpected browser login');
        },
        fetch: (url, init) => {
          expect(url).toBe(resource);
          if (new Headers(init?.headers).get('Authorization') === 'Bearer rotated')
            return Promise.resolve(new Response(null, { status: 204 }));
          grant = afterChallenge;
          return Promise.resolve(
            new Response(null, {
              status: 403,
              headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' },
            }),
          );
        },
      },
    );
  const first = provider();
  expect((await first.fetch(resource)).status).toBe(204);
  expect(first.isCurrent()).toBe(true);
  expect(first.taskAccount()).toBe('existing');
  afterChallenge = undefined;
  grant = original;
  const removed = provider();
  const rejected = removed.fetch(resource);
  expect(rejected).rejects.toThrow('Unauthorized');
  await rejected.catch(() => {});
  expect(removed.isCurrent()).toBe(false);
  grant = afterChallenge = makeGrant('access-only');
  expect(provider().fetch(resource)).rejects.toThrow('Unauthorized');
  grant = { ...original, accountId: 'original-account' };
  afterChallenge = { ...rotated, accountId: 'different-account' };
  const replaced = provider();
  expect(replaced.taskAccount()).toBe('original-account');
  const replacementError = await replaced.fetch(resource).catch((error: unknown) => error);
  expect(replacementError).toMatchObject({ message: 'Unauthorized' });
  grant = undefined;
  expect(provider().taskAccount()).toBeUndefined();
});

test('an abandoned request still stores the tokens that the provider already replaced', async () => {
  const resource = 'https://tools.example.test/mcp';
  const tokens = (name: string) => ({
    access_token: name,
    token_type: 'Bearer',
    refresh_token: `${name}-refresh`,
  });
  let grant: JsonValue | undefined = {
    resource,
    client: { client_id: 'fixture-client' },
    tokens: tokens('spent'),
  };
  const request = new AbortController();
  const answer = (path: string) => {
    if (path === '/mcp') return new Response(null, { status: 401 });
    if (path !== '/token') return new Response(null, { status: 404 });
    // The provider has replaced the refresh token when the caller gives up.
    request.abort();
    return Response.json(tokens('replaced'));
  };
  const provider = new McpOAuth(
    {
      name: 'private',
      source: 'global',
      config: { transport: 'http', url: resource, oauth: true },
    },
    {
      cwd: '/',
      digest,
      scheduler: { after: () => () => {} },
      now: () => 0,
      nonce: () => 'fixture-state',
      environment: () => ({}),
      readGrant: () => grant,
      writeGrant: (_server, value) => {
        grant = structuredClone(value);
      },
      withGrantLock: (_server, _signal, work) => work(),
      callback: () => {
        throw new Error('Unexpected browser login');
      },
      fetch: async (url, init) => {
        const response = answer(new URL(url).pathname);
        await Promise.resolve();
        init?.signal?.throwIfAborted();
        return response;
      },
    },
  );
  await provider.fetch(resource, { signal: request.signal }).catch(() => {});
  expect(request.signal.aborted).toBe(true);
  expect(grant).toMatchObject({ tokens: tokens('replaced') });
});
