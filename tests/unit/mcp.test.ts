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
  expect(provider.clientInformation()).toMatchObject({ client_id: 'registered-id' });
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
  const { mcpValue } = await import('../../packages/tools/src/mcp');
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

test('MCP truncation keeps byte limits and error markers even for escaped or multibyte text', async () => {
  const { boundedMcpText, boundedMcpResult, jsonBytes, mcpLimits } =
    await import('../../packages/tools/src/mcp-limits');
  expect(boundedMcpText('short', 2048, 'text')).toBe('short');
  expect(boundedMcpText('long', 0, 'text')).toBe('');
  const text = boundedMcpText('ä'.repeat(5000), 2048, 'text');
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
  expect(text).not.toContain('�');
  expect(boundedMcpResult({ content: [] })).toEqual({ content: [] });
  for (const result of [
    { isError: true, content: [{ type: 'text', text: '"\\'.repeat(50000) }] },
    'ä'.repeat(100000),
    Array.from({ length: 40000 }, () => null),
  ]) {
    const bounded = boundedMcpResult(result);
    expect(jsonBytes(bounded)).toBeLessThanOrEqual(mcpLimits.resultBytes);
    expect(bounded).toMatchObject({ truncated: true });
  }
  expect(
    boundedMcpResult({ isError: true, content: [{ type: 'text', text: 'x'.repeat(100000) }] }),
  ).toMatchObject({ isError: true });
});
