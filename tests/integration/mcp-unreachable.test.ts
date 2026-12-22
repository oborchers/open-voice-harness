import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { cleanup, launch, outcome, put, workspace } from './mcp-helpers';
import { outagePeer } from './mcp-unreachable-peer';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const unreachable = {
  status: 'failed',
  reason: 'server_unreachable',
  server: 'notes',
  delivery: 'not_sent',
  message: 'Server notes is not reachable. Nothing was sent.',
};

function fixture(url: string) {
  const options = workspace('');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.notes]\ntransport="http"\ntimeout_ms=300\nurl="${url}"`,
  );
  const app = launch(options);
  const call = async (name: 'read_note' | 'write_note') =>
    outcome(await app.tools.invoke('mcp_call', { name: `notes__${name}`, arguments: '{}' })).result;
  return { app, call };
}

async function connected() {
  const peer = outagePeer();
  const f = fixture(peer.url);
  await f.app.mcp.discover('notes');
  return { peer, ...f };
}

/** Moves the wall clock past the pause between two attempts to reach a server. */
function later() {
  const now = Date.now();
  const clock = spyOn(Date, 'now').mockImplementation(() => now + 6000);
  cleanup.push(() => clock.mockRestore());
}

test.each([
  ['a closed port', () => closedPort()],
  ['an unknown host name', () => 'http://notes.invalid/mcp'],
  ['a failed TLS handshake', () => outagePeer().url.replace('http:', 'https:')],
])('%s is reported as not sent', async (_name, url) => {
  const f = fixture(url());
  expect(await f.app.mcp.discover('notes')).toEqual(unreachable);
  expect(await f.call('write_note')).toEqual(unreachable);
});

function closedPort() {
  const listener = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const { href } = listener.url;
  void listener.stop(true);
  return href;
}

test.each(['read_note', 'write_note'] as const)(
  '%s on a server that stopped before the request is not sent',
  async (name) => {
    const f = await connected();
    await f.peer.stop();
    expect(await f.call(name)).toEqual(unreachable);
    expect(await f.call(name)).toEqual(unreachable);
    expect(f.app.mcp.list()).toMatchObject([{ name: 'notes', status: 'unavailable' }]);
    expect(f.peer.received[name]).toBe(0);
  },
);

test('a write accepted by a server that dies stays unknown, the next call is not sent', async () => {
  const f = await connected();
  f.peer.fail('die');
  expect(await f.call('write_note')).toEqual({ status: 'unknown', reason: 'connection_lost' });
  expect(await f.call('write_note')).toEqual(unreachable);
  expect(f.peer.received.write_note).toBe(1);
});

test('a read accepted by a server that dies failed and can be repeated', async () => {
  const f = await connected();
  f.peer.fail('die');
  expect(await f.call('read_note')).toEqual({
    status: 'failed',
    reason: 'connection_lost',
    retryable: true,
  });
});

// The delivery proof relies on this: a followed redirect would end in a refused connection.
test('a redirected write is not followed blindly and stays unknown', async () => {
  const f = await connected();
  f.peer.redirect(closedPort());
  expect(await f.call('write_note')).toEqual({ status: 'unknown', reason: 'connection_lost' });
  expect(f.peer.received.write_note).toBe(1);
});

test.each([
  ['write_note', { status: 'unknown', reason: 'idle_timeout' }],
  ['read_note', { status: 'failed', reason: 'idle_timeout', retryable: true }],
] as const)('a timeout of %s', async (name, result) => {
  const f = await connected();
  f.peer.fail('hang');
  expect(await f.call(name)).toEqual(result);
});

test.each(['read_note', 'write_note'] as const)(
  '%s reaches a returned server once the pause is over, without repeating the lost call',
  async (name) => {
    const f = await connected();
    await f.peer.stop();
    expect(await f.call(name)).toEqual(unreachable);
    f.peer.start();
    const before = f.peer.received.requests;
    expect(await f.call(name)).toEqual(unreachable);
    expect(f.peer.received.requests).toBe(before);
    later();
    expect(await f.call(name)).toMatchObject({ content: [{ type: 'text', text: 'done' }] });
    expect(f.peer.received[name]).toBe(1);
    expect(f.app.mcp.list()).toMatchObject([{ name: 'notes', status: 'ready' }]);
  },
);

test('a watcher hears once that a server is back, and nothing is checked without one', async () => {
  const f = await connected();
  await f.peer.stop();
  await f.call('read_note');
  f.peer.start();
  const idle = f.peer.received.requests;
  await Bun.sleep(5500);
  expect(f.peer.received.requests).toBe(idle);
  const returned: string[] = [];
  cleanup.push(f.app.mcp.watchOutages((server) => returned.push(server)));
  await Bun.sleep(5500);
  expect(returned).toEqual(['notes']);
  expect(f.peer.received.requests).toBe(idle + 1);
  await Bun.sleep(5500);
  expect(f.peer.received).toMatchObject({ requests: idle + 1, read_note: 0 });
  // The check found the old session gone. The next call opens a new one and is sent once.
  expect(await f.call('write_note')).toMatchObject({ content: [{ type: 'text', text: 'done' }] });
  expect(f.peer.received.write_note).toBe(1);
}, 30000);
