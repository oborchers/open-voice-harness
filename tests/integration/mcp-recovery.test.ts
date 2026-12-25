import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { EffectGate } from '@ovh/core';
import { cleanup, httpPeer, launch, outcome, put, workspace, loaded } from './mcp-helpers';
import { recoveryPeer, tool } from './mcp-recovery-helper';
import { client, provider } from './live-tool-helper';
import { startTestRuntime as start } from '../fixtures/runtime';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture(profile = '', hook = '', healthyOptions: Parameters<typeof httpPeer>[0] = {}) {
  const peer = recoveryPeer();
  const healthy = httpPeer(healthyOptions);
  const options = workspace(profile);
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"
[servers.healthy]
transport="http"
url="${healthy.url}"`,
  );
  if (hook) {
    const path = join(options.root, 'hook.ts');
    put(path, hook);
    put(
      join(options.home, 'hooks.toml'),
      `config_version=1
[[pre_tool]]
command=${JSON.stringify(process.execPath)}
args=[${JSON.stringify(path)}]`,
    );
  }
  return { peer, healthy, options };
}

test.each(['generic', 'direct', 'port'])(
  '%s new access rediscovers only the expired HTTP session and dispatches once',
  async (route) => {
    const f = fixture();
    const app = launch(f.options);
    await loaded(app, 'remote', 'healthy');
    await f.peer.expire(() => app.mcp.list());
    for (let count = 0; count < 3; count++) await app.tools.invoke('mcp_list', {});
    expect(f.peer.counts.initialize).toBe(1);
    const result =
      route === 'port'
        ? await app.mcp.invoke('remote__echo', {})
        : outcome(
            await app.tools.invoke(
              route === 'direct' ? 'remote__echo' : 'mcp_call',
              route === 'direct' ? {} : { name: 'remote__echo', arguments: '{}' },
            ),
          );
    if (route === 'port') expect(result).toBe('delivered');
    else
      expect(result).toMatchObject({
        status: 'succeeded',
        result: { content: [{ type: 'text', text: 'delivered' }] },
      });
    expect(f.peer.counts).toMatchObject({ initialize: 2, list: 2, call: 1 });
    expect(f.healthy.counts).toMatchObject({ initialize: 1, list: 1, call: 0 });
  },
);

test('simultaneous authorized accesses share one paginated recovery without sharing actions', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  f.peer.catalog([tool('other'), tool('echo')]);
  const listed = Promise.withResolvers<void>();
  void f.peer.holdList(listed.promise);
  const first = app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
  const second = app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
  listed.resolve();
  expect((await Promise.all([first, second])).map(outcome)).toMatchObject([
    { status: 'succeeded' },
    { status: 'succeeded' },
  ]);
  expect(f.peer.counts).toMatchObject({ initialize: 2, list: 3, call: 2 });
});

test.each(['changed', 'removed'])(
  '%s definition does not inherit the old permission decision',
  async (change) => {
    const f = fixture();
    const app = launch(f.options);
    await loaded(app, 'remote');
    await f.peer.expire(() => app.mcp.list());
    f.peer.catalog([tool(change === 'removed' ? 'replacement' : 'echo', 'Changed action')]);
    const old = outcome(await app.tools.invoke('remote__echo', {}));
    expect(old.status).toBe(change === 'removed' ? 'unavailable' : 'failed');
    expect(old.result).toMatchObject({ delivery: 'not_sent' });
    expect(f.peer.counts.call).toBe(0);
    if (change === 'changed') {
      expect(
        outcome(await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }))
          .status,
      ).toBe('succeeded');
      expect(f.peer.counts.call).toBe(1);
    }
  },
);

test.each(['action', 'discovery', 'disabled-discovery'])(
  'recovery respects %s permission without dispatching',
  async (denied) => {
    const f = fixture(
      denied === 'disabled-discovery' ? '[profile.tools]\nenabled=["mcp_call"]' : '',
      `const call = JSON.parse(await Bun.stdin.text());
process.exit(call.qualifiedName === ${JSON.stringify(denied === 'action' ? 'remote__echo' : 'mcp_discover')} ? 1 : 0);`,
    );
    const app = launch(f.options);
    // A denied discovery also keeps the startup load from reading the catalog.
    if (denied === 'action') await loaded(app, 'remote');
    else await app.mcp.discover('remote');
    await f.peer.expire(() => app.mcp.list());
    const result = outcome(
      await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }),
    );
    expect(result.status).not.toBe('succeeded');
    expect(f.peer.counts).toMatchObject({ initialize: 1, list: 1, call: 0 });
  },
);

test.each(['offline', 'auth'])(
  'persistent %s reports missing delivery and creates no later action',
  async (failure) => {
    const f = fixture();
    const app = launch(f.options);
    await loaded(app, 'remote');
    await f.peer.expire(() => app.mcp.list());
    if (failure === 'offline') f.peer.break();
    else f.peer.requireAuth();
    const result = outcome(
      await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }),
    );
    expect(result).toMatchObject({
      status: failure === 'offline' ? 'unavailable' : 'needs auth',
      result: { delivery: 'not_sent' },
    });
    const listed = app.mcp.list() as { name: string; status: string }[];
    expect(listed.find(({ name }) => name === 'remote')?.status).toBe(
      failure === 'offline' ? 'unavailable' : 'needs auth',
    );
    const requests = { ...f.peer.counts };
    await app.tools.invoke('mcp_list', {});
    expect(f.peer.counts).toEqual(requests);
    expect(f.peer.counts.call).toBe(0);
    expect(
      app.store
        .events(0)
        .filter(({ type }) => type === 'tool.requested')
        .map(({ data }) => JSON.stringify(data))
        .filter((data) => data.includes('mcp_task')),
    ).toHaveLength(0);
  },
);

test('a remote action accepted before loss stays unknown and is never replayed by discovery', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  f.peer.dropReply();
  const result = outcome(
    await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }),
  );
  expect(result).toMatchObject({ status: 'unknown', result: { status: 'unknown' } });
  expect(f.peer.counts.call).toBe(1);
  await app.tools.invoke('mcp_list', {});
  await Bun.sleep(30);
  expect(f.peer.counts.initialize).toBe(1);
  expect(
    outcome(await app.tools.invoke('mcp_discover', { server: 'remote', cursor: null })).status,
  ).toBe('succeeded');
  expect(f.peer.counts).toMatchObject({ initialize: 2, list: 2, call: 1 });
});

test('recovery keeps the live call, conversation and unrelated in-flight action', async () => {
  const held = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<void>();
  const f = fixture(
    `[profile]
prompt="Recovery fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fixture"`,
    '',
    { callGate: held.promise, onCall: () => accepted.resolve() },
  );
  const live = provider();
  const app = start(f.options, { liveSockets: live.factory });
  cleanup.push(() => app.close());
  await loaded(app, 'remote', 'healthy');
  const audio = await client(app.url, cleanup);
  const sessionId = app.store.conversations.selected(f.options.cwd)!;
  const pending = app.tools.invoke('mcp_call', {
    name: 'healthy__echo',
    arguments: '{"text":"in flight"}',
  });
  await accepted.promise;
  await f.peer.expire(() => app.mcp.list());
  const reply = live.result('recovered');
  live.call('recovered', 'remote__echo', {});
  const output = JSON.parse((await reply).item.output) as { external: { text: string } };
  expect(JSON.parse(output.external.text)).toMatchObject({ status: 'succeeded' });
  held.resolve();
  expect(outcome(await pending).status).toBe('succeeded');
  expect(app.store.conversations.selected(f.options.cwd)).toBe(sessionId);
  expect(app.store.session(sessionId).state).toBe('live');
  expect(live.requests.filter((frame) => frame['type'] === 'session.start')).toHaveLength(1);
  expect(audio.ws.readyState).toBe(WebSocket.OPEN);
  expect(
    JSON.stringify(live.requests.find((frame) => frame['type'] === 'session.start')),
  ).toContain('Do not promise later delivery without a saved task');
  expect(f.healthy.counts.call).toBe(1);
  expect(f.peer.counts.call).toBe(1);
});

test('a direct call joining on page two keeps its handler and its own permission check', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  expect(app.tools.definitions().map(({ name }) => name)).toContain('remote__echo');
  f.peer.catalog([tool('first'), tool('echo')]);
  const release = Promise.withResolvers<void>();
  let page = 0;
  const discovery = app.mcp.discover.bind(app.mcp);
  const started = Promise.withResolvers<void>();
  // Hold page two after page one has replaced the active catalog.
  const held = spyOn(app.mcp, 'discover').mockImplementation(async (...args) => {
    if (++page === 2) {
      started.resolve();
      await release.promise;
    }
    return discovery(...args);
  });
  try {
    const first = app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
    await started.promise;
    const second = app.tools.invoke('remote__echo', {});
    release.resolve();
    expect((await Promise.all([first, second])).map(outcome)).toMatchObject([
      { status: 'succeeded' },
      { status: 'succeeded' },
    ]);
    expect(f.peer.counts).toMatchObject({ initialize: 2, list: 3, call: 2 });
  } finally {
    held.mockRestore();
    release.resolve();
  }
});

test('cancelling the first caller does not cancel another authorized recovery waiter', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  const release = Promise.withResolvers<void>();
  const started = f.peer.holdList(release.promise);
  const firstSignal = new AbortController();
  const first = app.tools
    .invoke(
      'mcp_call',
      { name: 'remote__echo', arguments: '{}' },
      undefined,
      true,
      firstSignal.signal,
    )
    .then(
      () => 'unexpected success',
      () => 'cancelled',
    );
  await started;
  const second = app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
  // Allow the second caller's independent action permission check to complete.
  await Bun.sleep(5);
  firstSignal.abort();
  expect(await first).toBe('cancelled');
  release.resolve();
  expect(outcome(await second).status).toBe('succeeded');
  expect(f.peer.counts).toMatchObject({ initialize: 2, list: 2, call: 1 });
});

test.each(['arguments', 'schema'])(
  'invalid local %s are explicitly not sent after recovery',
  async (invalid) => {
    const f = fixture();
    const app = launch(f.options);
    if (invalid === 'schema') {
      const descriptor = tool('echo');
      Object.assign(descriptor.inputSchema, {
        type: 'object',
        $schema: 'https://invalid.example/schema',
      });
      f.peer.catalog([descriptor]);
    }
    await loaded(app, 'remote');
    await f.peer.expire(() => app.mcp.list());
    const result = outcome(
      await app.tools.invoke('mcp_call', {
        name: 'remote__echo',
        arguments: invalid === 'arguments' ? '{"extra":true}' : '{}',
      }),
    );
    expect(result).toMatchObject({ status: 'failed', result: { delivery: 'not_sent' } });
    expect(f.peer.counts).toMatchObject({ initialize: 2, list: 2, call: 0 });
  },
);

test.each(['same account', 'different account'])(
  'OAuth recovery with %s preserves only the matching permission identity',
  async (account) => {
    const options = workspace();
    const peer = httpPeer({ oauth: true, tools: [tool('echo')] });
    put(
      join(options.home, 'mcp.toml'),
      `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"
oauth=true`,
    );
    const app = launch(options);
    expect(await app.mcp.discover('remote')).toMatchObject({ status: 'needs auth' });
    const login = (await app.mcp.login('remote')) as { authorizationUrl: string };
    await fetch(login.authorizationUrl);
    await app.mcp.discover('remote');
    // The new sign-in makes the conversation read the catalog on its own as well.
    for (let tries = 0; peer.counts.list < 2 && tries < 500; tries++) await Bun.sleep(5);
    await loaded(app, 'remote');
    const { mcpRuntime } = await import('../../packages/server/src/platform/mcp-runtime');
    const runtime = mcpRuntime(options.cwd, join(options.home, 'state'));
    const grant = runtime.readGrant('remote') as Record<
      string,
      import('@ovh/core/contracts').JsonValue
    >;
    // Simulate externally renewed tokens or a newly signed-in account before the new access.
    runtime.writeGrant('remote', {
      ...grant,
      ...(account === 'different account'
        ? { accountId: 'other-fixture-account' }
        : { expiresAt: 1 }),
    });
    const result = outcome(await app.tools.invoke('remote__echo', {}));
    if (account === 'same account') {
      // A renewed token reads the expired session's catalog once and nothing else.
      expect(peer.counts.list).toBe(3);
      expect(result.status).toBe('succeeded');
      expect(peer.counts.call).toBe(1);
    } else {
      expect(result).toMatchObject({ status: 'failed', result: { delivery: 'not_sent' } });
      expect(peer.counts.call).toBe(0);
      expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('succeeded');
      expect(peer.counts.call).toBe(1);
    }
  },
);

test('standalone execution port recovers a lost session without a voice registry', async () => {
  const { McpTools } = await import('@ovh/tools');
  const { mcpRuntime } = await import('../../packages/server/src/platform/mcp-runtime');
  const peer = recoveryPeer();
  const options = workspace();
  const mcp = new McpTools(
    {
      instructions: [],
      skills: [],
      hooks: [],
      origins: {},
      mcpServers: [
        { name: 'remote', source: 'global', config: { transport: 'http', url: peer.url } },
      ],
    },
    mcpRuntime(options.cwd, join(options.home, 'state')),
  );
  cleanup.push(() => mcp.close());
  await mcp.discover('remote');
  await peer.expire(() => mcp.list());
  expect(await mcp.invoke('remote__echo', {})).toBe('delivered');
  expect(peer.counts).toMatchObject({ initialize: 2, list: 2, call: 1 });
});

test('cancelling every recovery waiter prevents dispatch and allows a later fresh access', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  const release = Promise.withResolvers<void>();
  const started = f.peer.holdList(release.promise);
  const controller = new AbortController();
  const first = app.tools
    .invoke(
      'mcp_call',
      { name: 'remote__echo', arguments: '{}' },
      undefined,
      true,
      controller.signal,
    )
    .then(
      () => 'unexpected success',
      () => 'cancelled',
    );
  await started;
  controller.abort();
  expect(await first).toBe('cancelled');
  release.resolve();
  expect(f.peer.counts.call).toBe(0);
  expect(
    outcome(await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' })).status,
  ).toBe('succeeded');
  expect(f.peer.counts.call).toBe(1);
});

test('a local recovery exception reports not_sent without exposing the internal error', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  const broken = spyOn(app.mcp.taskClient('remote')!, 'grantStatus').mockImplementation(() => {
    throw new Error('Synthetic internal diagnostic, never model-facing');
  });
  try {
    const reply = await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
    expect(outcome(reply)).toMatchObject({
      status: 'failed',
      result: { delivery: 'not_sent', reason: 'MCP catalog recovery failed' },
    });
    expect(reply.text).not.toContain('Synthetic internal diagnostic');
    expect(f.peer.counts.call).toBe(0);
  } finally {
    broken.mockRestore();
  }
});

test('an asynchronously rejected discovery gate is explicitly not sent', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  const broken = spyOn(EffectGate.prototype, 'invoke').mockRejectedValue(
    new Error('Synthetic rejected gate detail'),
  );
  try {
    const reply = await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' });
    expect(outcome(reply)).toMatchObject({
      status: 'failed',
      result: { delivery: 'not_sent', reason: 'MCP catalog recovery failed' },
    });
    expect(reply.text).not.toContain('Synthetic rejected gate detail');
    expect(f.peer.counts.call).toBe(0);
  } finally {
    broken.mockRestore();
  }
});

test('a cyclic recovery catalog stops without dispatching the authorized action', async () => {
  const f = fixture();
  const app = launch(f.options);
  await loaded(app, 'remote');
  await f.peer.expire(() => app.mcp.list());
  f.peer.cyclePages();
  const result = outcome(
    await app.tools.invoke('mcp_call', { name: 'remote__echo', arguments: '{}' }),
  );
  expect(result).toMatchObject({
    status: 'failed',
    result: { delivery: 'not_sent', reason: 'MCP repeated cursor' },
  });
  expect(f.peer.counts).toMatchObject({ initialize: 2, list: 4, call: 0 });
});

test('discovery reports invalid replay declarations in status and logs after catalog pagination', async () => {
  const peer = recoveryPeer();
  peer.catalog([tool('echo'), tool('later')]);
  // Without the discovery permission, no load at the start reads the catalog first.
  const options = workspace('[profile.tools]\nenabled=["mcp_list"]');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"
idempotency_keys={echo="wrong_key", later="also_wrong", absent="request_id"}
`,
  );
  const app = launch(options);
  const warnings = () => (app.mcp.list() as { warnings?: string[] }[])[0]?.warnings ?? [];
  const first = (await app.mcp.discover('remote')) as { nextCursor: string };
  expect(warnings()).toEqual([
    'idempotency_keys: tool "echo" has no input argument "wrong_key"; lost receipts remain unknown.',
  ]);
  await app.mcp.discover('remote', undefined, first.nextCursor);
  expect(warnings()).toHaveLength(3);
  expect(warnings().join(' ')).toContain('tool "absent" is missing from the catalog');
  const status = outcome(await app.tools.invoke('mcp_list', {})).result as { warnings: string[] }[];
  expect(status[0]?.warnings).toEqual(warnings());
  const logged = app.store
    .events(0)
    .filter(({ type }) => type === 'mcp.stderr')
    .map(({ data }) => data as { source: string; stderr: string });
  expect(logged.map(({ stderr }) => stderr)).toEqual(warnings());
  expect(logged.every(({ source }) => source === 'remote')).toBe(true);
  expect(peer.counts.call).toBe(0);
  peer.catalog([tool('echo')]);
  await app.mcp.reload('remote', new AbortController().signal);
  expect(warnings().join(' ')).toContain('tool "later" is missing from the catalog');
});
