import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { cleanup, launch, outcome, put, workspace } from './mcp-helpers';
import { recoveryPeer, tool } from './mcp-recovery-helper';
import type { McpObservation } from '@ovh/core/contracts';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture() {
  const peer = recoveryPeer();
  const options = workspace();
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.remote]
transport="http"
url="${peer.url}"`,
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
  await app.mcp.discover('remote');
  await peer.expire(() => app.mcp.list());
  expect(app.tools.definitions().map(({ name }) => name)).toContain('remote__echo');
  expect(outcome(await app.tools.invoke('remote__echo', {})).status).toBe('succeeded');
  expect(peer.counts).toMatchObject({ initialize: 2, list: 2, call: 1 });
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
