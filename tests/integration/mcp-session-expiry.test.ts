import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { cleanup, launch, outcome, put, workspace } from './mcp-helpers';
import { recoveryPeer, tool } from './mcp-recovery-helper';
import type { McpObservation } from '@ovh/core/contracts';
import { client, provider } from './live-tool-helper';
import { startTestRuntime as start } from '../fixtures/runtime';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture(peerOptions: Parameters<typeof recoveryPeer>[0] = {}, config = '') {
  const peer = recoveryPeer(peerOptions);
  const options = workspace();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"
${config}`,
  );
  return { peer, app: launch(options) };
}

test.each(['generic', 'direct', 'port'])(
  '%s call rejected by an expired session recovers within the same invocation',
  async (route) => {
    const { peer, app } = fixture();
    await app.mcp.discover('remote');
    peer.rejectCalls();
    const reply =
      route === 'port'
        ? await app.mcp.invoke('remote__echo', {})
        : outcome(
            await app.tools.invoke(
              route === 'direct' ? 'remote__echo' : 'mcp_call',
              route === 'direct' ? {} : { name: 'remote__echo', arguments: '{}' },
            ),
          );
    if (route === 'port') expect(reply).toBe('delivered');
    else expect(reply).toMatchObject({ status: 'succeeded' });
    expect(peer.counts).toMatchObject({ initialize: 2, list: 2, refused: 1, call: 1 });
    const calls = app.store.events(0).filter(({ type }) => type === 'tool.requested');
    expect(calls.filter(({ data }) => JSON.stringify(data).includes('remote__echo'))).toHaveLength(
      1,
    );
  },
);

test('expiry of the idle stream keeps a direct tool available for transparent recovery', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote', undefined, undefined, ['echo']);
  await peer.expire(() => app.mcp.list());
  expect(app.tools.definitions().map(({ name }) => name)).toContain('remote__echo');
  expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('succeeded');
  expect(peer.counts).toMatchObject({ initialize: 2, list: 2, call: 1 });
});

test('a session that expires after another client renewed the tokens is not an outage', async () => {
  const peer = recoveryPeer();
  const options = workspace();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"
oauth=true`,
  );
  const grant = (token: string) =>
    put(
      join(options.home, 'state/oauth/remote.json'),
      JSON.stringify({
        resource: peer.url,
        tokens: { access_token: token, token_type: 'Bearer' },
      }),
    );
  grant('fixture-access-first');
  const app = launch(options);
  await app.mcp.discover('remote', undefined, undefined, ['echo']);
  grant('fixture-access-renewed');
  await peer.expire(() => app.mcp.list());
  expect(outcome(await app.tools.invoke('mcp_list', {})).result).toMatchObject([
    { name: 'remote', status: 'idle' },
  ]);
  expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('succeeded');
  expect(peer.counts).toMatchObject({ initialize: 2, call: 1 });
  const observations = app.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .map(({ data }) => data as unknown as McpObservation);
  expect(observations.map(({ reason }) => reason)).toContain('grant_changed');
  expect(observations.filter(({ state }) => state === 'unavailable')).toEqual([]);
});

test('a catalog read rejected by an expired session fails as repeatable, not as an outage', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote');
  peer.rejectList();
  expect(await app.mcp.discover('remote')).toEqual({
    status: 'failed',
    reason: 'session_expired',
    retryable: true,
  });
  expect(app.mcp.list()).toMatchObject([{ name: 'remote', status: 'idle' }]);
  expect(await app.mcp.discover('remote')).toMatchObject({ status: 'ready' });
  expect(peer.counts.initialize).toBe(2);
});

test('a catalog read cut off by an expired event stream fails as repeatable', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote');
  const released = Promise.withResolvers<void>();
  const started = peer.holdList(released.promise);
  const pending = app.tools.invoke('mcp_discover', { server: 'remote', cursor: null });
  await started;
  await peer.expire(() => app.mcp.list());
  expect(outcome(await pending)).toMatchObject({
    status: 'failed',
    result: { status: 'failed', reason: 'connection_lost', retryable: true },
  });
  released.resolve();
});

test('a second session rejection stops after one retry with proof of no action', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote');
  peer.rejectCalls(2);
  expect(outcome(await app.tools.invoke('remote__echo', {}))).toMatchObject({
    status: 'unavailable',
    result: { reason: 'session_expired', delivery: 'not_sent' },
  });
  expect(peer.counts).toMatchObject({ initialize: 2, list: 2, refused: 2, call: 0 });
});

test.each([400, 503])(
  'HTTP %s gives no non-delivery proof and is never retried',
  async (status) => {
    const { peer, app } = fixture();
    await app.mcp.discover('remote');
    peer.rejectCalls(1, status);
    expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('unknown');
    expect(peer.counts).toMatchObject({ initialize: 1, list: 1, refused: 1, call: 0 });
  },
);

test('recovery after a rejected call checks the approved definition before dispatch', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote');
  peer.rejectCalls();
  peer.catalog([tool('echo', 'Changed action')]);
  expect(outcome(await app.tools.invoke('remote__echo', {}))).toMatchObject({
    status: 'failed',
    result: { delivery: 'not_sent' },
  });
  expect(peer.counts).toMatchObject({ initialize: 2, list: 2, refused: 1, call: 0 });
});

test('HTTP diagnostics retain the exchange and a bounded response without credentials or raw session IDs', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote');
  peer.rejectCalls(
    1,
    400,
    'Bad Request: Missing session ID session-1. Bearer fixture-bearer-secret. ' +
      '{"access_token":"fixture-access-secret"} ' +
      'ä'.repeat(400),
  );
  expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('unknown');
  const observations = app.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .map(({ data }) => data as unknown as McpObservation);
  const failure = observations.find(
    ({ httpMethod, rpcMethod }) => httpMethod === 'POST' && rpcMethod === 'tools/call',
  );
  expect(failure).toMatchObject({ code: 400, errorClass: 'http', reason: 'unknown' });
  expect(failure?.sessionIdHash).toMatch(/^[a-f0-9]{64}$/);
  expect(failure?.responseExcerpt).toStartWith('Bad Request: Missing session ID');
  expect(Array.from(failure?.responseExcerpt ?? '')).toHaveLength(300);
  const encoded = JSON.stringify(observations);
  for (const secret of ['session-1', 'fixture-bearer-secret', 'fixture-access-secret'])
    expect(encoded).not.toContain(secret);
});

test('GET expiry diagnostics distinguish the stream from a rejected tool call', async () => {
  const { peer, app } = fixture();
  await app.mcp.discover('remote');
  await peer.expire(() => app.mcp.list());
  const failure = app.store
    .events(0)
    .filter(({ type }) => type === 'mcp.observation')
    .map(({ data }) => data as unknown as McpObservation)
    .find(({ httpMethod, code }) => httpMethod === 'GET' && code === 404);
  expect(failure?.sessionIdHash).toMatch(/^[a-f0-9]{64}$/);
  expect(failure?.rpcMethod).toBeUndefined();
  expect(peer.counts.call).toBe(0);
});

test('a live voice invocation recovers a rejected call without another model step or call', async () => {
  const peer = recoveryPeer();
  const options = workspace(`[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="websocket"
responsesModel="fixture"`);
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"`,
  );
  const live = provider();
  const app = start(options, { liveSockets: live.factory });
  cleanup.push(() => app.close());
  await app.mcp.discover('remote');
  const audio = await client(app.url, cleanup);
  const sessionId = app.store.conversations.selected(options.cwd)!;
  peer.rejectCalls();
  const reply = live.result('one-invocation');
  live.call('one-invocation', 'remote__echo', {});
  const result = JSON.parse((await reply).item.output) as { external: { text: string } };
  expect(JSON.parse(result.external.text)).toMatchObject({ status: 'succeeded' });
  expect(peer.counts).toMatchObject({ initialize: 2, list: 2, refused: 1, call: 1 });
  expect(app.store.conversations.selected(options.cwd)).toBe(sessionId);
  expect(app.store.session(sessionId).state).toBe('live');
  expect(audio.ws.readyState).toBe(WebSocket.OPEN);
  expect(live.requests.filter((frame) => frame['type'] === 'session.start')).toHaveLength(1);
});

test.each(['disconnect', 'timeout'] as const)(
  'a POST %s keeps the outcome unknown without replay',
  async (mode) => {
    const { peer, app } = fixture({}, 'timeout_ms=50');
    await app.mcp.discover('remote');
    peer.failReply(mode);
    expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('unknown');
    expect(peer.counts).toMatchObject({ initialize: 1, list: 1, call: 1, refused: 0 });
  },
);

test('HTTP 404 without an established session ID is never replayed', async () => {
  const { peer, app } = fixture({ session: false });
  await app.mcp.discover('remote');
  peer.rejectCalls();
  expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('unknown');
  expect(peer.counts).toMatchObject({ initialize: 1, list: 1, call: 0, refused: 1 });
});
