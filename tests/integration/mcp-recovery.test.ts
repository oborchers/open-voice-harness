import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { cleanup, httpPeer, launch, outcome, put, workspace } from './mcp-helpers';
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
    await app.mcp.discover('remote');
    await app.mcp.discover('healthy');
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
  await app.mcp.discover('remote');
  await f.peer.expire(() => app.mcp.list());
  f.peer.catalog([tool('other'), tool('echo')]);
  const listed = Promise.withResolvers<void>();
  f.peer.holdList(listed.promise);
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
    await app.mcp.discover('remote');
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
    await app.mcp.discover('remote');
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
    await app.mcp.discover('remote');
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
  await app.mcp.discover('remote');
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
transport="websocket"
responsesModel="fixture"`,
    '',
    { callGate: held.promise, onCall: () => accepted.resolve() },
  );
  const live = provider();
  const app = start(f.options, { liveSockets: live.factory });
  cleanup.push(() => app.close());
  await app.mcp.discover('remote');
  await app.mcp.discover('healthy');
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
