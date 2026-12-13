import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveConfig, parseConfig } from '@ovh/core';
import type { HttpTool, JsonValue } from '@ovh/core/contracts';
import { httpTools } from '@ovh/tools';
import { httpRequest } from '../../packages/tools/src/http';
import { httpDefinition, httpHarness } from '../http-helper';
import {
  httpDeclarations,
  validateHttpDeclaration,
} from '../../packages/server/src/platform/http-declarations';
import { HttpResults } from '../../packages/server/src/platform/http-results';
import { installHttp } from '../../packages/server/src/bootstrap/http';
import { McpDispatch } from '../../packages/server/src/ingress/mcp-dispatch';
import { rejects } from '../rejections';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});
function setup(options: Parameters<typeof httpHarness>[0] = {}) {
  const h = httpHarness({
    request: () => Promise.resolve({ status: 200, contentType: '', text: 'page😀text' }),
    ...options,
  });
  cleanup.push(() => h.close());
  return h;
}
const parse = (value: unknown) =>
  parseConfig({ config_version: 1, profile: { tools: { http: [value] } } }).profile!.tools!
    .http![0]!;

test('HTTP templates encode URL components and preserve JSON argument types', () => {
  const tool = {
    ...httpDefinition,
    method: 'POST' as const,
    headers: {
      Accept: 'application/{kind}',
      Authorization: { secret: 'secret:test', prefix: 'Bearer ' },
    },
    body: { value: '{value}', nested: ['prefix {kind}', true, null], other: 2 },
  };
  expect(
    httpRequest(tool, { id: 'a/b?c=x', kind: 'json', value: { enabled: true } }),
  ).toMatchObject({
    url: 'https://api.example.test/items/a%2Fb%3Fc%3Dx',
    headers: { Accept: 'application/json' },
    body: '{"value":{"enabled":true},"nested":["prefix json",true,null],"other":2}',
  });
  expect(
    httpRequest({ ...httpDefinition, url: 'https://api.example.test/{value}' }, { value: 42 }).url,
  ).toEndWith('/42');
  expect(() => httpRequest(httpDefinition, null)).toThrow('object');
  expect(() => httpRequest(httpDefinition, {})).toThrow('Missing');
  expect(() =>
    httpRequest({ ...httpDefinition, url: 'https://{id}.example.test/' }, { id: 'other' }),
  ).toThrow('origin');
});

test('declarations validate credential structure and prohibit dynamic origins and GET bodies', () => {
  for (const url of [
    'file:///tmp/x',
    'https://user:pass@example.test',
    'https://{host}.example.test/x',
  ])
    expect(() => validateHttpDeclaration({ ...httpDefinition, url }, {}, false)).toThrow();
  expect(() => validateHttpDeclaration({ ...httpDefinition, body: {} }, {}, false)).toThrow('body');
  for (const headers of [
    { Host: 'override' },
    { 'bad name': 'x' },
    { Authorization: 'token' },
    { Accept: 'secret:bad' },
    { Accept: 'a\nb' },
    { Authorization: { secret: 'secret:test', prefix: 'a\nb' } },
  ])
    expect(() => validateHttpDeclaration({ ...httpDefinition, headers }, {}, false)).toThrow();
  validateHttpDeclaration(
    { ...httpDefinition, headers: { Authorization: { secret: 'secret:test' } } },
    {},
    false,
  );
  expect(() =>
    parse({ ...httpDefinition, headers: { Authorization: { secret: 'raw-token' } } }),
  ).toThrow('configuration');
});

test('project declarations need exact user-owned secret and private-origin approvals and cannot approve themselves', () => {
  const h = setup();
  const home = join(h.root, 'home'),
    cwd = join(h.root, 'work');
  mkdirSync(join(cwd, '.ovh/tools'), { recursive: true });
  mkdirSync(home);
  const tool: HttpTool = {
    ...httpDefinition,
    headers: { Authorization: { secret: 'secret:test' } },
    allow_private_network: true,
  };
  writeFileSync(join(cwd, '.ovh/tools', 'test.json'), JSON.stringify(tool));
  const approvals = {
    http_secret_origins: { 'secret:test': ['https://api.example.test'] },
    http_private_origins: ['https://api.example.test'],
  };
  const layer = (tools: object) => ({ config_version: 1, profile: { tools } });
  const load = (config = effectiveConfig([], true)) =>
    httpDeclarations({ cwd, home, config }, parse);
  expect(() => load()).toThrow('secret origin');
  expect(() => load(effectiveConfig([{ name: 'project', value: layer(approvals) }], true))).toThrow(
    'secret origin',
  );
  expect(() =>
    load(
      effectiveConfig(
        [{ name: 'global', value: layer({ http_secret_origins: approvals.http_secret_origins }) }],
        true,
      ),
    ),
  ).toThrow('private origin');
  expect(
    load(effectiveConfig([{ name: 'profile:global:default', value: layer(approvals) }], true)),
  ).toEqual([{ ...tool, privateOrigins: ['https://api.example.test'] }]);
  expect(load(effectiveConfig([], false))).toEqual([]);
  const self = effectiveConfig(
    [{ name: 'profile:project:default', value: layer({ http: [tool], ...approvals }) }],
    false,
  );
  expect(() => load(self)).toThrow('secret origin');
  const wrong = {
    ...approvals,
    http_secret_origins: { 'secret:test': ['https://other.example.test'] },
  };
  expect(() => load(effectiveConfig([{ name: 'global', value: layer(wrong) }], true))).toThrow(
    'secret origin',
  );
});

test('home and explicit-directory loading validate every file and reject duplicate and reserved names', () => {
  const h = setup();
  const home = join(h.root, 'home'),
    cwd = join(h.root, 'work');
  mkdirSync(join(home, 'tools'), { recursive: true });
  mkdirSync(cwd);
  writeFileSync(join(home, 'tools/z.json'), JSON.stringify(httpDefinition));
  writeFileSync(join(home, 'tools/ignore.txt'), 'ignored');
  const load = (tools: object = {}) =>
    httpDeclarations(
      {
        home,
        cwd,
        config: effectiveConfig(
          [{ name: 'global', value: { config_version: 1, profile: { tools } } }],
          false,
        ),
      },
      parse,
    );
  expect(load()).toEqual([httpDefinition]);
  expect(() => load({ http: [httpDefinition] })).toThrow('Duplicate');
  expect(() => load({ http: [{ ...httpDefinition, name: 'http_result' }] })).toThrow('Duplicate');
  for (const name of ['notify', 'ask', 'agent_status'])
    expect(() => load({ http: [{ ...httpDefinition, name }] })).toThrow('reserved');
  expect(load({ http_directory: '../home/tools' })).toMatchObject([httpDefinition]);
  expect(load({ http_directory: join(home, 'tools') })).toMatchObject([httpDefinition]);
  expect(load({ http_directory: 'absent' })).toEqual([]);
});

test('paged storage preserves Unicode, bounds requested pages, reports capacity and cleans session data', () => {
  const h = setup();
  const results = new HttpResults({ root: join(h.root, 'results'), capacity: 20, pageChars: 2 });
  cleanup.push(() => results.close());
  expect(() => results.page('../other', 0)).toThrow('not found');
  const first = results.save('😀ab', {}) as Record<string, JsonValue>;
  expect(first).toMatchObject({ output: '😀', total: 4, nextOffset: 2 });
  const id = first['resultId'] as string;
  expect(results.page(id, 1, 999)).toMatchObject({ output: '😀', nextOffset: 2 });
  expect(results.page(id, 2, 999)).toMatchObject({ output: 'ab', nextOffset: null });
  expect(results.page(id, 99)).toMatchObject({ output: '', nextOffset: null });
  expect(() => results.page(id, -1)).toThrow('Invalid');
  expect(() => results.page(id, 0, 0)).toThrow('Invalid');
  expect(() => results.save('x'.repeat(30), {})).toThrow('capacity');
  results.close();
  results.close();
  expect(readdirSync(join(h.root, 'results'))).toEqual([]);
  expect(() => results.page(id, 0)).toThrow('not found');
});

test('runtime redacts reflected credentials and transport errors, missing credentials never call transport', async () => {
  let requests = 0;
  const h = setup({
    declarations: [{ ...httpDefinition, headers: { Authorization: { secret: 'secret:test' } } }],
    secrets: { get: () => Promise.resolve(undefined), set: () => Promise.resolve() },
    request: () => {
      requests++;
      return Promise.resolve({ status: 200, text: '', contentType: '' });
    },
  });
  expect((await h.run()).result['error']).toContain('credential unavailable');
  expect(requests).toBe(0);
  const bad = setup({ declarations: [{ ...httpDefinition, headers: { Accept: '{id}' } }] });
  expect((await bad.run('rest_test', { id: 'a\nb' })).result['error']).toContain('header value');
  const reflected = setup({
    declarations: [{ ...httpDefinition, headers: { Authorization: { secret: 'secret:test' } } }],
    secrets: { get: () => Promise.resolve('fixture-sensitive'), set: () => Promise.resolve() },
    request: () => Promise.reject(new Error('failed fixture-sensitive')),
  });
  expect((await reflected.run()).result['error']).toBe('failed [secret]');
});

test('cross-origin redirects do not forward headers or bodies, and secretless reads can continue', async () => {
  const seen: string[] = [];
  const request = (input: { url: URL }) => {
    seen.push(input.url.origin);
    return Promise.resolve(
      seen.length === 1
        ? { status: 302, location: 'https://other.example.test/x', contentType: '', text: '' }
        : { status: 200, contentType: '', text: 'done' },
    );
  };
  const h = setup({
    declarations: [{ ...httpDefinition, allow_redirects: true, headers: { Accept: 'text/plain' } }],
    request,
  });
  expect((await h.run()).result['error']).toContain('another origin');
  expect(seen).toHaveLength(1);
  seen.length = 0;
  const safe = setup({ declarations: [{ ...httpDefinition, allow_redirects: true }], request });
  expect((await safe.run()).result['output']).toBe('done');
  expect(seen).toHaveLength(2);
});

test('registry handles empty HTTP catalogs, strict nullable page arguments and empty argument pages', async () => {
  const h = setup({ declarations: [] });
  expect(httpTools(h.tools, [], h.runtime)).toEqual([]);
  expect(h.tools.definitions()).toEqual([]);
  httpTools(h.tools, [httpDefinition], h.runtime);
  expect(h.tools.definitions().map((tool) => tool.name)).toEqual(['rest_test', 'http_result']);
  const first = await h.run();
  expect(
    (
      await h.run('http_result', {
        result_id: first.result['resultId']!,
        offset: null,
        length: null,
      })
    ).status,
  ).toBe('succeeded');
  expect((await h.run('http_result', { result_id: 'absent' })).result['error']).toContain(
    'not found',
  );
});

test('bootstrap exposes only HTTP tools, principal-owned results and journalled MCP correlations', async () => {
  const h = setup({ declarations: [] });
  const empty = installHttp(h.tools, {
    home: h.root,
    cwd: h.root,
    config: effectiveConfig([], false),
  });
  expect(empty.bridge(h.gate).definitions()).toEqual([]);
  empty.close();
  const config = effectiveConfig(
    [
      {
        name: 'global',
        value: {
          config_version: 1,
          profile: {
            secret_store: 'env',
            tools: {
              http: [
                { ...httpDefinition, name: 'external_rest', url: 'https://api.example.test/' },
              ],
            },
          },
        },
      },
    ],
    false,
  );
  const installed = installHttp(h.tools, { home: h.root, cwd: h.root, config });
  cleanup.push(() => installed.close());
  const bridge = installed.bridge(h.gate);
  expect(bridge.definitions().map((tool) => tool.name)).toEqual(['external_rest', 'http_result']);
  const input = {
    name: 'http_result',
    arguments: { result_id: 'absent' },
    principal: 'alice',
    correlation: 'call',
    signal: new AbortController().signal,
  };
  await rejects(bridge.invoke(input), 'principal');
  await rejects(bridge.invoke({ ...input, name: 'bash' }), 'unavailable');
  const dispatch = new McpDispatch({} as never, undefined, bridge);
  const catalog = await dispatch.call(
    'tools/list',
    {},
    {
      sender: 'alice',
      key: '',
      signal: input.signal,
      access: { owner: '', submit: false, loopback: true },
    },
  );
  expect(JSON.stringify(catalog)).toContain('external_rest');
});

test('dot segments cannot escape URL templates, including query placeholders', () => {
  for (const id of ['.', '..']) {
    expect(() => httpRequest(httpDefinition, { id })).toThrow('dot segments');
    expect(() =>
      httpRequest({ ...httpDefinition, url: 'https://api.example.test/?q={id}' }, { id }),
    ).toThrow('dot segments');
  }
  expect(httpRequest(httpDefinition, { id: 'release.v1' }).url).toEndWith('/release.v1');
});

test('project redirects require a user-owned origin grant', () => {
  const h = setup();
  const home = join(h.root, 'home'),
    cwd = join(h.root, 'work');
  mkdirSync(join(cwd, '.ovh/tools'), { recursive: true });
  mkdirSync(home);
  const tool = { ...httpDefinition, allow_redirects: true };
  writeFileSync(join(cwd, '.ovh/tools/rest.json'), JSON.stringify(tool));
  const load = (name: string, origins: string[]) =>
    httpDeclarations(
      {
        home,
        cwd,
        config: effectiveConfig(
          [
            {
              name,
              value: { config_version: 1, profile: { tools: { http_redirect_origins: origins } } },
            },
          ],
          true,
        ),
      },
      parse,
    );
  expect(() => load('global', [])).toThrow('redirects are not approved');
  expect(() => load('project', ['https://api.example.test'])).toThrow('redirects are not approved');
  expect(() => load('global', ['https://other.example.test'])).toThrow(
    'redirects are not approved',
  );
  expect(load('global', ['https://api.example.test'])).toMatchObject([tool]);
});

test('result lifetime and LRU recover capacity without exposing another session result', () => {
  const h = setup();
  let now = 0;
  const store = new HttpResults({
    root: join(h.root, 'ttl'),
    capacity: 8,
    pageChars: 4,
    ttlMs: 100,
    now: () => now,
  });
  cleanup.push(() => store.close());
  const id = (value: JsonValue) => (value as { resultId: string }).resultId;
  const first = id(store.save('1111', {}));
  const second = id(store.save('2222', {}));
  store.page(first, 0); // Keep the first response recently used.
  const third = id(store.save('3333', {}));
  expect(() => store.page(second, 0)).toThrow('evicted');
  expect(store.page(first, 0)).toMatchObject({ output: '1111' });
  expect(() => h.runtime.page(first, 0)).toThrow('this session');
  now = 101;
  expect(() => store.page(third, 0)).toThrow('expired');
  expect(store.save('44444444', {})).toMatchObject({ output: '4444', total: 8 });
});

test('pinned DNS callback supports all and single lookups, and IPv6 transition addresses stay private', async () => {
  const { pinnedLookup } = await import('../../packages/server/src/platform/http-network');
  const { publicAddress } = await import('../../packages/server/src/platform/tool-web');
  const pinned = { address: '203.0.113.4', family: 4 };
  const lookup = pinnedLookup(pinned);
  lookup('example.test', { all: true }, (error, addresses) => {
    expect(error).toBeNull();
    expect(addresses).toEqual([pinned]);
  });
  lookup('example.test', { all: false }, (error, address, family) => {
    expect(error).toBeNull();
    expect(address).toBe(pinned.address);
    expect(family).toBe(4);
  });
  for (const address of ['2002:ac10:1::1', '2001::1', '2001:0:1::1', '2001:0000:1::1'])
    expect(publicAddress(address)).toBe(false);
  expect(publicAddress('2606:4700:4700::1111')).toBe(true);
});

test('denied and invalid MCP calls retain their journal without executing, and invalid result handles cannot cross the bridge', async () => {
  const h = setup({
    declarations: [],
    before: () => Promise.resolve({ allowed: false, reason: 'needs approval' }),
  });
  const config = effectiveConfig(
    [
      {
        name: 'global',
        value: { config_version: 1, profile: { tools: { http: [httpDefinition] } } },
      },
    ],
    false,
  );
  const installed = installHttp(h.tools, { home: h.root, cwd: h.root, config });
  cleanup.push(() => installed.close());
  const bridge = installed.bridge(h.gate);
  const context = { principal: 'alice', signal: new AbortController().signal };
  const denied = await bridge.invoke({
    ...context,
    name: 'rest_test',
    arguments: { id: 'one' },
    correlation: 'denied',
  });
  expect(JSON.parse(denied.text)).toMatchObject({ status: 'denied' });
  const invalid = await bridge.invoke({
    ...context,
    name: 'rest_test',
    arguments: {},
    correlation: 'invalid',
  });
  expect(JSON.parse(invalid.text)).toMatchObject({ status: 'failed' });
  for (const args of [null, [], {}, { result_id: 1 }])
    await rejects(
      bridge.invoke({ ...context, name: 'http_result', arguments: args, correlation: 'result' }),
      'principal',
    );
  const dispatch = new McpDispatch({} as never, undefined, bridge);
  const reply = await dispatch.call(
    'tools/call',
    { name: 'rest_test', arguments: { id: 'one' } },
    {
      sender: 'alice',
      key: '',
      signal: context.signal,
      access: { owner: '', submit: false, loopback: true },
    },
  );
  expect(reply['isError']).toBe(true);
});
