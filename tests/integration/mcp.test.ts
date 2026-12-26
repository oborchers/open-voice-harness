import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { trust } from '@ovh/server';
import { mcpMessageBytes } from '../../packages/tools/src/mcp-limits';
import { configuration } from '../../packages/server/src/bootstrap/configuration';
import { loadSources } from '../../packages/server/src/bootstrap/sources';
import {
  cleanup,
  put,
  workspace,
  launch,
  outcome,
  stdio,
  httpPeer,
  stdioFixture,
  loaded,
} from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

test('lazy stdio and HTTP discovery route duplicate names, wrap descriptions and results, validate schemas and isolate credentials', async () => {
  const opts = workspace();
  const peer = httpPeer();
  const marker = join(opts.root, 'started');
  const old = process.env.OVH_UNRELATED_SECRET;
  const explicit = process.env.OVH_MCP_FIXTURE_SECRET;
  process.env.OVH_UNRELATED_SECRET = 'fixture-unrelated';
  process.env.OVH_MCP_FIXTURE_SECRET = 'fixture-explicit';
  cleanup.push(() => {
    if (old === undefined) delete process.env.OVH_UNRELATED_SECRET;
    else process.env.OVH_UNRELATED_SECRET = old;
    if (explicit === undefined) delete process.env.OVH_MCP_FIXTURE_SECRET;
    else process.env.OVH_MCP_FIXTURE_SECRET = explicit;
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n${stdio('local', marker, '', 'env_vars=["OVH_MCP_FIXTURE_SECRET"]')}\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  expect(existsSync(marker)).toBe(false);
  expect(peer.counts.initialize).toBe(0);
  expect(app.mcp.list()).toMatchObject([
    { name: 'local', status: 'idle' },
    { name: 'remote', status: 'idle' },
  ]);
  const local = await app.tools.invoke('mcp_discover', { server: 'local', query: '' });
  expect(local.text).toContain('local__echo');
  expect(local.text).not.toContain('inputSchema');
  const described = await app.tools.invoke('mcp_discover', { server: 'local', query: 'echo' });
  expect(described.text).toContain('tool_description');
  expect(described.text).toContain('inputSchema');
  expect(existsSync(marker)).toBe(true);
  const remote = await app.tools.invoke('mcp_discover', {
    server: 'remote',
    query: 'echo unsupported',
  });
  expect(remote.text).toContain('remote__echo');
  expect(outcome(remote).result).toMatchObject({
    hits: [
      { name: 'remote__echo', call: 'direct' },
      { name: 'remote__unsupported', call: 'mcp_call' },
    ],
  });
  const first = await app.tools.invoke('mcp_call', {
    name: 'local__echo',
    arguments: JSON.stringify({ text: 'one' }),
  });
  expect(first.source).toBe('mcp:local/echo');
  expect(first.text).toContain('one');
  expect(first.text).toContain(opts.cwd);
  expect(first.text).toContain('[credential]');
  expect(first.text).not.toContain('fixture-unrelated');
  const second = await app.tools.invoke('mcp_call', {
    name: 'remote__echo',
    arguments: JSON.stringify({ text: 'two' }),
  });
  expect(second.source).toBe('mcp:remote/echo');
  expect(second.text).toContain('http');
  expect(second.text).not.toContain('one');
  expect(outcome(await app.tools.invoke('remote__echo', { text: 123 })).status).toBe('failed');
  expect(
    outcome(await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{' })).status,
  ).toBe('failed');
  expect(await app.mcp.invoke('remote__echo', { extra: 'invalid' })).toMatchObject({
    status: 'failed',
  });
  expect(await app.mcp.invoke('missing', {})).toMatchObject({ delivery: 'not_sent' });
  expect(peer.counts.call).toBe(1);
  expect(outcome(await app.tools.invoke('remote__echo', { text: 'direct' })).status).toBe(
    'succeeded',
  );
  await app.mcp.load('remote'); // replacement preserves the registry's unique names
  const descriptions = app.store
    .events(0)
    .filter(
      (event) =>
        event.type === 'external.input' && JSON.stringify(event.data).includes('tool_description'),
    );
  expect(descriptions.length).toBeGreaterThan(1);
  const effective = await fetch(`${app.url}v1/config/effective`).then((r) => r.text());
  expect(effective).not.toContain('OVH_MCP_FIXTURE_SECRET');
  expect(effective).not.toContain('fixture-explicit');
});

test('dead HTTP and hanging stdio servers do not block startup or a healthy server, and retry backoff avoids reconnects', async () => {
  const opts = workspace();
  const dead = httpPeer({ hang: true });
  const good = httpPeer();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n${stdio('hang', join(opts.root, 'hang'), 'hang')}\ntimeout_ms=50\n[servers.dead]\ntransport="http"\nurl="${dead.url}"\ntimeout_ms=50\n[servers.good]\ntransport="http"\nurl="${good.url}"`,
  );
  const app = launch(opts);
  const now = performance.now();
  const pending = app.mcp.load('dead');
  expect(await app.mcp.load('good')).toMatchObject({ status: 'ready' });
  expect(await pending).toEqual({ status: 'unavailable' });
  expect(performance.now() - now).toBeLessThan(1500);
  const deadRequests = dead.counts.requests;
  expect(await app.mcp.load('dead')).toEqual({ status: 'unavailable' });
  expect(dead.counts.requests).toBe(deadRequests);
  expect(await app.mcp.load('hang')).toEqual({ status: 'unavailable' });
  expect(await app.mcp.load('absent')).toEqual({ status: 'unavailable' });
  expect(await app.mcp.login('absent')).toEqual({ status: 'unavailable' });
  expect(await app.mcp.login('good')).toEqual({ status: 'unavailable' });
});

test('Codex import is read-only, native entries win, untrusted project entries are ignored, executable import is announced first', async () => {
  const opts = workspace('[profile]\nmcp_servers=["duplicate", "imported"]');
  const path = join(opts.root, 'codex-fixture.toml');
  const marker = join(opts.root, 'imported-started');
  const text = `[mcp_servers.duplicate]\ncommand="not-used"\n[mcp_servers.imported]\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify([stdioFixture, 'imported', marker])}\n[mcp_servers.unsupported]\ncommand="not-used"\nenv={INLINE_SECRET="do-not-log-this-value"}\n[mcp_servers.excluded]\ncommand="not-used"`;
  put(path, text);
  const before = statSync(path).mtimeMs;
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\nimport_codex=true\ncodex_path=${JSON.stringify(path)}\n${stdio('duplicate', join(opts.root, 'native-started'))}`,
  );
  put(join(opts.cwd, '.ovh/mcp.toml'), 'this is untrusted invalid configuration');
  const app = launch(opts);
  expect(app.sources.mcpServers.map((s) => s.name)).toEqual(['duplicate', 'imported']);
  expect(app.sources.mcpServers[0]?.source).toBe('global');
  expect(app.sources.diagnostics?.join()).toContain('unsupported fields env');
  expect(app.sources.diagnostics?.join()).not.toContain('do-not-log-this-value');
  expect(await app.mcp.load('imported')).toMatchObject({
    status: 'announcement required',
    command: process.execPath,
  });
  expect(existsSync(marker)).toBe(false);
  expect(await app.mcp.load('imported')).toMatchObject({ status: 'ready' });
  expect(existsSync(marker)).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe(text);
  expect(statSync(path).mtimeMs).toBe(before);
  trust(opts);
  put(
    join(opts.cwd, '.ovh/mcp.toml'),
    'config_version=1\n[servers.duplicate]\ntransport="http"\nurl="http://127.0.0.1:1/mcp"',
  );
  expect(loadSources(configuration(opts), []).sources.mcpServers[0]?.source).toBe('project');
});

test('MCP diagnostics omit malformed source contents and report missing Codex imports', () => {
  const opts = workspace();
  for (const text of ['config_version=999\nsecret="never-log"', '[invalid']) {
    put(join(opts.home, 'mcp.toml'), text);
    expect(loadSources(configuration(opts), []).sources.diagnostics).toContain(
      'MCP global: invalid mcp.toml',
    );
  }
  put(join(opts.home, 'mcp.toml'), 'config_version=1\nimport_codex=true\ncodex_path="missing"');
  expect(loadSources(configuration(opts), []).sources.diagnostics).toContain(
    'Codex: configuration missing',
  );
  put(join(opts.home, 'missing'), '[invalid');
  expect(loadSources(configuration(opts), []).sources.diagnostics).toContain(
    'Codex: configuration unreadable or malformed',
  );
});

test('pre_tool sees the qualified MCP target and can deny effects, while disabled tools remain unavailable', async () => {
  const opts = workspace();
  const peer = httpPeer();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const hook = join(opts.root, 'hook.mjs');
  const observed = join(opts.root, 'observed.json');
  put(
    hook,
    `import {writeFileSync} from 'node:fs'; const call=JSON.parse(await Bun.stdin.text());writeFileSync(${JSON.stringify(observed)},JSON.stringify(call));process.exit(call.qualifiedName==='remote__echo'?1:0);`,
  );
  put(
    join(opts.home, 'hooks.toml'),
    `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify([hook])}`,
  );
  const app = launch(opts);
  await app.tools.invoke('mcp_discover', { server: 'remote', query: '' });
  const denied = await app.tools.invoke('mcp_call', {
    name: 'remote__echo',
    arguments: '{"text":"no effect"}',
  });
  expect(outcome(denied).status).toBe('denied');
  expect(JSON.parse(readFileSync(observed, 'utf8'))).toMatchObject({
    qualifiedName: 'remote__echo',
    source: 'mcp:remote/echo',
    arguments: { text: 'no effect' },
  });
  expect(peer.counts.call).toBe(0);
  expect(await app.mcp.invoke('remote__echo', { text: 'port effect denied' })).toMatchObject({
    status: 'denied',
  });
  expect(peer.counts.call).toBe(0);
  const disabled = workspace('[profile.tools]\nenabled=[]');
  put(
    join(disabled.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  expect(launch(disabled).tools.definitions()).toEqual([]);
});

test('unsupported transports, bearer references, tool filters, pagination and server errors fail explicitly', async () => {
  const opts = workspace();
  const paged = httpPeer({ mode: 'paged' });
  const broken = httpPeer({ mode: 'call-error' });
  const old = process.env.OVH_MCP_BEARER;
  process.env.OVH_MCP_BEARER = 'fixture-bearer';
  cleanup.push(() => {
    if (old === undefined) delete process.env.OVH_MCP_BEARER;
    else process.env.OVH_MCP_BEARER = old;
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1
[servers.future]
transport="future"
[servers.missing]
transport="http"
url="${paged.url}"
bearer_token_env_var="OVH_MISSING_FIXTURE_ENV"
[servers.paged]
transport="http"
url="${paged.url}"
bearer_token_env_var="OVH_MCP_BEARER"
enabled_tools=["echo"]
disabled_tools=["unsupported"]
[servers.filtered]
transport="http"
url="${paged.url}"
enabled_tools=["absent"]
[servers.disabled]
transport="http"
url="${paged.url}"
disabled_tools=["echo","unsupported"]
[servers.broken]
transport="http"
url="${broken.url}"`,
  );
  const app = launch(opts);
  await loaded(app, 'paged', 'filtered', 'disabled', 'broken');
  const read = paged.counts.list;
  expect(await app.mcp.load('future')).toEqual({ status: 'unavailable' });
  expect(await app.mcp.load('missing')).toEqual({ status: 'needs auth' });
  expect(await app.mcp.load('paged')).toMatchObject({
    status: 'ready',
    tools: [{ name: 'paged__echo' }],
  });
  expect(paged.counts.list - read).toBe(2);
  expect(await app.mcp.load('filtered')).toMatchObject({ tools: [] });
  expect(await app.mcp.load('disabled')).toMatchObject({ tools: [] });
  const discoveries = await Promise.all([app.mcp.load('broken'), app.mcp.load('broken')]);
  expect(discoveries).toMatchObject([{ status: 'ready' }, { status: 'ready' }]);
  const failure = await app.tools.invoke('broken__echo', { text: 'fail' });
  expect(outcome(failure).status).toBe('failed');
  expect(failure.text).toContain('Fixture arguments rejected');
  expect(outcome(await app.tools.invoke('broken__echo', { text: 'healthy' })).status).toBe(
    'succeeded',
  );
  expect(broken.counts.initialize).toBe(1);
});

test('a repeated cursor is reported and a catalog of 1001 tools is accessible', async () => {
  const opts = workspace();
  const cyclic = httpPeer({ mode: 'repeated' });
  const oversized = httpPeer({ mode: 'oversized' });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.cyclic]\ntransport="http"\nurl="${cyclic.url}"\n[servers.oversized]\ntransport="http"\nurl="${oversized.url}"`,
  );
  const app = launch(opts);
  // One write per tool blocks the server for seconds where the disk is slow.
  let storedTogether = false;
  const unsubscribe = app.store.subscribe(({ type, seq }) => {
    if (type !== 'external.input') return;
    storedTogether = app.store.events(seq + 999).length > 0;
    unsubscribe();
  });
  // The load at the start reads two pages of the cyclic catalog before it gives up.
  while (cyclic.counts.list < 2) await Bun.sleep(5);
  expect(await app.mcp.load('cyclic')).toMatchObject({
    status: 'failed',
    reason: 'MCP repeated cursor',
  });
  expect(cyclic.counts.list).toBe(4);
  const catalog = await app.mcp.load('oversized');
  // A list of names stays in one piece instead of reaching the model in pages.
  expect((catalog as { tools: unknown[] }).tools).toHaveLength(1001);
  expect(catalog).not.toHaveProperty('resultId');
  expect(storedTogether).toBe(true);
  expect(await app.mcp.accepts('oversized__t1000', { text: 'last tool' })).toBe(true);
  expect(
    outcome(
      await app.tools.invoke('mcp_call', {
        name: 'oversized__t1000',
        arguments: JSON.stringify({ text: 'last tool' }),
      }),
    ).status,
  ).toBe('succeeded');
});

test('a catalog whose descriptions cannot be stored is not offered', async () => {
  const opts = workspace();
  const peer = httpPeer();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const external = app.store.external.bind(app.store);
  app.store.external = () => {
    throw new Error('Disk full');
  };
  const failed = await app.mcp.load('remote').catch((error: unknown) => String(error));
  expect(failed).toContain('Disk full');
  expect(app.mcp.catalog('remote')).toBeUndefined();
  app.store.external = external;
  expect(await app.mcp.load('remote')).toMatchObject({ status: 'ready' });
});

test('standalone MCP port can discover and route without a voice registry', async () => {
  const { McpTools } = await import('@ovh/tools');
  const { mcpRuntime } = await import('../../packages/server/src/platform/mcp-runtime');
  const opts = workspace();
  const peer = httpPeer();
  const mcp = new McpTools(
    {
      instructions: [],
      skills: [],
      hooks: [],
      origins: {},
      mcpServers: [
        { name: 'standalone', source: 'global', config: { transport: 'http', url: peer.url } },
      ],
    },
    mcpRuntime(opts.cwd, join(opts.home, 'state')),
  );
  cleanup.push(() => mcp.close());
  expect(await mcp.load('standalone')).toMatchObject({ status: 'ready' });
  expect(await mcp.invoke('standalone__echo', { text: 'direct port' })).toMatchObject({
    label: 'http',
  });
  expect(await mcp.invoke('missing', {})).toMatchObject({
    status: 'failed',
    delivery: 'not_sent',
  });
  expect(mcp.source('missing')).toBe('mcp:catalog');
});

test('stdio application errors keep the child available for the next healthy call', async () => {
  const opts = workspace();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n${stdio('local', join(opts.root, 'started'))}`,
  );
  const app = launch(opts);
  await app.mcp.load('local');
  const failed = await app.tools.invoke('mcp_call', {
    name: 'local__echo',
    arguments: '{"text":"rpc-error"}',
  });
  expect(outcome(failed).status).toBe('failed');
  expect(failed.text).toContain('Fixture arguments rejected');
  expect(app.mcp.list()).toMatchObject([{ name: 'local', status: 'ready' }]);
  const healthy = await app.tools.invoke('mcp_call', {
    name: 'local__echo',
    arguments: '{"text":"healthy"}',
  });
  expect(outcome(healthy).status).toBe('succeeded');
  expect(healthy.text).toContain('healthy');
  const failures = app.store.events(0).filter(({ type }) => type === 'tool.failed');
  expect(failures[0]?.data).toMatchObject({
    error: 'MCP error -32602: Fixture arguments rejected',
    name: 'mcp_call',
  });
  expect(typeof (failures[0]?.data as { durationMs?: unknown }).durationMs).toBe('number');
  app.mcp.close();
  expect(app.store.events(0).find(({ type }) => type === 'mcp.stderr')?.data).toMatchObject({
    source: 'local',
    stderr: 'fixture stderr must never reach the harness log\n',
  });
});

async function readMcpPages(app: ReturnType<typeof launch>, first: unknown) {
  type Page = { resultId: string; output: string; nextOffset: number | null };
  let page = first as Page;
  let json = page.output;
  while (page.nextOffset !== null) {
    page = outcome(
      await app.tools.invoke('status', statusArgs(page.resultId, { offset: page.nextOffset })),
    ).result as Page;
    json += page.output;
  }
  return JSON.parse(json) as unknown;
}

test('oversized catalog entries stay complete and are callable through the generic route', async () => {
  const opts = workspace();
  const schema = { type: 'object', properties: {}, required: [], additionalProperties: false };
  const description = 'ä'.repeat(5000);
  const largeSchema = {
    ...schema,
    required: ['value'],
    properties: { value: { type: 'string', enum: ['x', 'z'.repeat(66000)] } },
  };
  const peer = httpPeer({
    tools: [
      { name: 'large_description', description, inputSchema: schema },
      { name: 'large_schema', inputSchema: largeSchema },
    ],
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const found = (await app.mcp.discover({ server: 'remote', query: 'large' })) as {
    hits: unknown;
  };
  const hits = (await readMcpPages(app, found.hits)) as {
    name: string;
    description: string;
    inputSchema: unknown;
    call: string;
  }[];
  expect(hits.map(({ name, call }) => [name, call])).toEqual([
    ['remote__large_description', 'direct'],
    ['remote__large_schema', 'mcp_call'],
  ]);
  expect(hits[0]?.description).toContain(description);
  expect(hits[1]?.inputSchema).toEqual(largeSchema);
  expect(
    outcome(
      await app.tools.invoke('mcp_call', {
        name: 'remote__large_schema',
        arguments: '{"value":"x"}',
      }),
    ).status,
  ).toBe('succeeded');
});

test('large MCP results page all blocks and structured data, with one remote invocation', async () => {
  const opts = workspace();
  const result = {
    content: [
      { type: 'text', text: 'ä😃'.repeat(50000) },
      { type: 'image', data: 'aA==', mimeType: 'image/png' },
    ],
    structuredContent: { count: 50000 },
  };
  const large = httpPeer({ result });
  const oversized = httpPeer({
    result: { content: [{ type: 'text', text: 'x'.repeat(mcpMessageBytes) }] },
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.large]\ntransport="http"\nurl="${large.url}"\n[servers.oversized]\ntransport="http"\nurl="${oversized.url}"`,
  );
  const app = launch(opts);
  await app.mcp.load('large');
  const response = outcome(await app.tools.invoke('large__echo', { text: 'result' }));
  expect(response.status).toBe('succeeded');
  expect(await readMcpPages(app, response.result)).toEqual(result);
  expect(large.counts.call).toBe(1);
  await app.mcp.load('oversized');
  expect(outcome(await app.tools.invoke('oversized__echo', { text: 'result' }))).toMatchObject({
    status: 'unknown',
    result: { reason: 'connection_lost' },
  });
});

test('builtin discovers a user MCP and calls its canonical schema through the same gate', async () => {
  const { builtinHarness } = await import('../builtin-helper');
  const { McpTools } = await import('@ovh/tools');
  const { mcpRuntime } = await import('../../packages/server/src/platform/mcp-runtime');
  const opts = workspace();
  const peer = httpPeer({
    tools: [
      {
        name: 'echo',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', pattern: '^allowed$' } },
          required: [],
        },
      },
    ],
  });
  let calls = 0;
  const seen: import('@ovh/core/contracts').ModelTurn[] = [];
  const h = builtinHarness({
    model: {
      turn: (turn) => {
        seen.push(structuredClone(turn));
        return Promise.resolve(
          ++calls === 1
            ? {
                text: '',
                finish: 'tools',
                toolCalls: [{ name: 'mcp_discover', input: { server: 'remote', query: '' } }],
              }
            : calls === 2
              ? {
                  text: '',
                  finish: 'tools',
                  toolCalls: [
                    {
                      name: 'mcp_call',
                      input: { name: 'remote__echo', arguments: '{"text":"allowed"}' },
                    },
                  ],
                }
              : { text: 'Done', finish: 'stop', toolCalls: [] },
        );
      },
    },
  });
  const client = new McpTools(
    {
      instructions: [],
      skills: [],
      hooks: [],
      origins: {},
      mcpServers: [
        { name: 'remote', source: 'global', config: { transport: 'http', url: peer.url } },
      ],
    },
    mcpRuntime(opts.cwd, join(opts.home, 'state')),
  );
  client.install(h.registry, { invoke: (...args) => h.gate.invoke(...args) });
  cleanup.push(() => {
    client.close();
    h.close();
  });
  const finished = new Promise<void>((resolve) =>
    h.backend.subscribe((event) => {
      if (['completed', 'failed', 'lost'].includes(event.type)) resolve();
    }),
  );
  h.backend.submit(h.submission);
  await finished;
  expect(h.backend.status(h.submission.taskId)).toBe('completed');
  expect(peer.counts.call).toBe(1);
  expect(seen[0]!.tools.map((tool) => tool.name)).toContain('mcp_auth');
  expect(seen[0]!.tools.map((tool) => tool.name)).toContain('mcp_call');
  expect(h.store.calls(h.sessionId).map((call) => call.state)).toEqual(['succeeded', 'succeeded']);
  expect(seen[2]!.exchanges[1]!.results[0]!.text).toContain('allowed');
  expect(h.proof.authorizedBefore).toBe(2);
});

test('MCP cancellation reaches HTTP without closing another task call or the server', async () => {
  const opts = workspace();
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const callGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const peer = httpPeer({ callGate, onCall: started });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"\ntimeout_ms=86400000`,
  );
  const app = launch(opts);
  await app.tools.invoke('mcp_discover', { server: 'remote', query: '' });
  const pending = app.tools.invoke('mcp_call', {
    name: 'remote__echo',
    arguments: '{"text":"cancel"}',
  });
  await ready;
  app.tools.cancel();
  try {
    await pending;
    throw new Error('call was not cancelled');
  } catch (error) {
    expect(String(error)).toMatch(/interrupted|aborted/i);
  }
  release();
  const next = outcome(
    await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{"text":"next"}' }),
  );
  expect(next.status).toBe('succeeded');
});
