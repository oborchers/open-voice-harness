import { afterEach, expect, test } from 'bun:test';
import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import { cleanup, workspace, put, launch, outcome, httpPeer } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

test('OAuth PKCE callback, state check, refresh and restart keep credentials out of envelopes, logs and effective config', async () => {
  const opts = workspace();
  const peer = httpPeer({ oauth: true });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.private]\ntransport="http"\nurl="${peer.url}"\noauth=true`,
  );
  const app = launch(opts);
  const discover = () => app.tools.invoke('mcp_discover', { server: 'private' });
  expect(outcome(await discover()).result).toEqual({ status: 'needs auth' });
  expect(peer.counts.register).toBe(0);
  const firstCounts = { ...peer.counts };
  expect(outcome(await discover()).result).toEqual({ status: 'needs auth' });
  expect(peer.counts).toEqual(firstCounts);
  const login = outcome(await app.tools.invoke('mcp_auth', { server: 'private' })).result as {
    authorizationUrl: string;
  };
  expect(login.authorizationUrl).toContain('code_challenge_method=S256');
  const authUrl = new URL(login.authorizationUrl);
  const callback = new URL(authUrl.searchParams.get('redirect_uri')!);
  callback.searchParams.set('code', 'fixture-authorization-code');
  callback.searchParams.set('state', 'wrong-state');
  expect((await fetch(callback)).status).toBe(400);
  expect(peer.counts.token).toBe(0);
  expect((await fetch(login.authorizationUrl)).status).toBe(204);
  expect(peer.counts.token).toBe(1);
  const granted = await discover();
  expect(granted.text).toContain('private__echo');
  expect(granted.text).toContain('[credential]');
  const result = await app.tools.invoke('mcp_call', {
    name: 'private__echo',
    arguments: '{"text":"first"}',
  });
  expect(result.text).toContain('first');
  expect(result.text).not.toContain('fixture-access');
  peer.expire();
  const refreshed = await app.tools.invoke('private__echo', { text: 'refresh' });
  expect(refreshed.text).toContain('refresh');
  expect(peer.counts.refresh).toBe(1);
  const files = readdirSync(join(opts.home, 'state/oauth'));
  expect(files).toHaveLength(1);
  const grantPath = join(opts.home, 'state/oauth', files[0]!);
  expect(statSync(grantPath).mode & 0o777).toBe(0o600);
  expect(readFileSync(grantPath, 'utf8')).toContain('fixture-access-refreshed');
  expect(readFileSync(grantPath, 'utf8')).not.toContain('fixture-authorization-code');
  expect(readFileSync(grantPath, 'utf8')).not.toContain('"verifier"');
  const log = JSON.stringify(app.store.events(0));
  const effective = await fetch(`${app.url}v1/config/effective`).then((r) => r.text());
  for (const value of [
    'fixture-access-initial',
    'fixture-access-refreshed',
    'fixture-refresh',
    'fixture-authorization-code',
  ]) {
    expect(log).not.toContain(value);
    expect(effective).not.toContain(value);
  }
  app.close();
  // Avoid closing the already closed Store during cleanup.
  cleanup.pop();
  const restarted = launch(opts);
  expect(await restarted.mcp.discover('private')).toMatchObject({ status: 'ready' });
  expect(await restarted.mcp.invoke('private__echo', { text: 'restart' })).not.toEqual({
    status: 'needs auth',
  });
  expect(peer.counts.authorize).toBe(1);
});

test('corrupt OAuth grants can be replaced by login and provider interruption preserves the pending callback', async () => {
  const opts = workspace();
  const peer = httpPeer({ oauth: true });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.private]\ntransport="http"\nurl="${peer.url}"\noauth=true`,
  );
  put(join(opts.home, 'state/oauth/private.json'), '{broken grant');
  const app = launch(opts);
  expect(await app.mcp.discover('private')).toMatchObject({ status: 'needs auth' });
  const login = (await app.mcp.login('private')) as { authorizationUrl: string };
  expect(login.authorizationUrl).toContain('code_challenge');
  const sessionId = app.store.events(0)[0]!.sessionId;
  app.store.connect(parseId('ses', sessionId), 'provider');
  expect((await fetch(login.authorizationUrl)).status).toBe(204);
  expect(await app.mcp.discover('private')).toMatchObject({ status: 'ready' });
  app.store.connect(parseId('ses', sessionId), 'provider');
  expect(await app.mcp.invoke('private__echo', { text: 'after generation change' })).toMatchObject({
    label: 'http',
  });
  expect(peer.counts.initialize).toBe(1);
  expect(JSON.stringify(app.store.events(0))).not.toContain('fixture-access');
});

test('provider-generation changes retain a pending background MCP result', async () => {
  let release: () => void = () => {};
  let arrived: () => void = () => {};
  const callGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const peer = httpPeer({ callGate, onCall: () => arrived() });
  const opts = workspace();
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  await app.mcp.discover('remote');
  const pending = app.mcp.invoke('remote__echo', { text: 'background' });
  await request;
  app.store.connect(app.store.events(0)[0]!.sessionId, 'provider');
  release();
  expect(await pending).toMatchObject({ label: 'http', input: { text: 'background' } });
  expect(peer.counts.initialize).toBe(1);
});
