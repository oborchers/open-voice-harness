import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { main } from '../../apps/cli/index';
import { cleanup, httpPeer, launch, put, workspace } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

test('MCP CLI discovers OAuth metadata, waits for PKCE and updates a running service', async () => {
  const options = workspace();
  const peer = httpPeer({ oauth: true });
  const marker = join(options.root, 'must-not-start');
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.chief]
transport="http"
oauth=true
url="${peer.url}?private=fixture-url-secret"
[servers.offline]
transport="http"
url="${peer.url}/missing"
[servers.local]
transport="stdio"
command="${marker}"
[servers.unsupported]
transport="extension"
`,
  );
  const app = launch(options);
  const grant = join(options.home, 'state/oauth/chief.json');
  const output = spyOn(console, 'log').mockImplementation(() => {});
  cleanup.push(() => output.mockRestore());
  const run = (...args: string[]) => main(['mcp', ...args, '--home', options.home]);
  const discover = () => app.mcp.discover('chief');
  expect(await discover()).toMatchObject({ status: 'needs auth' });
  await run('list');
  expect(output.mock.calls.flat()).toEqual([
    '"chief"\thttp\tneeds auth',
    '"offline"\thttp\terror',
    '"local"\tstdio\tok',
    '"unsupported"\tunsupported\terror',
  ]);

  const startLogin = () => {
    const link = Promise.withResolvers<string>();
    output.mockImplementation((message: string) => {
      if (message.startsWith('Open this URL to sign in: '))
        link.resolve(message.slice('Open this URL to sign in: '.length));
    });
    return { pending: run('login', 'chief', '--no-browser'), link: link.promise };
  };
  const { pending, link } = startLogin();
  const auth = await link;
  expect(peer.counts.register).toBe(1);
  expect(readFileSync(grant, 'utf8')).not.toContain('"tokens"');
  expect(JSON.stringify(output.mock.calls)).not.toContain('Signed in.');
  expect((await fetch(auth)).status).toBe(204);
  await pending;
  expect(statSync(grant).mode & 0o777).toBe(0o600);
  expect(await discover()).toMatchObject({ status: 'ready' });
  expect(await app.mcp.invoke('chief__echo', { text: 'same process' })).toMatchObject({
    label: 'http',
  });
  await run('list');
  expect(output).toHaveBeenCalledWith('"chief"\thttp\tok');
  expect(JSON.stringify(output.mock.calls)).not.toContain('fixture-access');
  const next = startLogin();
  expect((await fetch(await next.link)).status).toBe(204);
  await next.pending;
  expect(peer.counts.register).toBe(1);
  expect(peer.counts.google).toBe(2);

  await run('list', '--json');
  const listing = JSON.parse(String(output.mock.lastCall?.[0])) as { servers: object[] };
  expect(listing.servers[0]).toEqual({ name: 'chief', transport: 'http', status: 'ok' });
  await run('logout', 'chief');
  expect(existsSync(grant)).toBe(false);
  expect(await app.mcp.invoke('chief__echo', { text: 'after logout' })).toEqual({
    status: 'needs auth',
  });
  await run('logout', 'chief');
  await run('list');
  expect(output).toHaveBeenLastCalledWith('"unsupported"\tunsupported\terror');
});

test('MCP CLI rejects unsupported login and keeps configuration errors free of values', async () => {
  const options = workspace();
  put(join(options.home, 'mcp.toml'), 'config_version=1\n[servers.local]\ntransport="stdio"');
  const run = (...args: string[]) => main(['mcp', ...args, '--home', options.home]);
  expect(() => run('unknown')).toThrow('Usage: ovh mcp');
  expect(() => run('list', 'extra')).toThrow('Usage: ovh mcp');
  await expect(run('login', 'missing')).rejects.toThrow('MCP server not found');
  await expect(run('login', 'local')).rejects.toThrow('oauth = true');
  put(
    join(options.home, 'profiles/test/profile.toml'),
    'config_version=1\n[profile]\nmcp_servers=[]',
  );
  await expect(run('login', 'local', '--profile', 'test')).rejects.toThrow('MCP server not found');
  put(join(options.home, 'mcp.toml'), 'fixture-secret=invalid');
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  await run('list');
  expect(warn.mock.calls.flat()).toEqual(['MCP global: invalid mcp.toml']);
});

test('separate CLI and service processes refresh one rotating grant once', async () => {
  const options = workspace();
  const bothRejected = Promise.withResolvers<void>();
  let expiredRequests = 0;
  let testingRefresh = false;
  const peer = httpPeer({
    oauth: true,
    refreshGate: bothRejected.promise,
    onUnauthorized: () => {
      if (testingRefresh && ++expiredRequests === 2) bothRejected.resolve();
    },
  });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.chief]
transport="http"
oauth=true
url="${peer.url}"`,
  );
  const app = launch(options);
  const login = (await app.mcp.login('chief')) as { authorizationUrl: string };
  expect((await fetch(login.authorizationUrl)).status).toBe(204);
  expect(await app.mcp.discover('chief')).toMatchObject({ status: 'ready' });
  testingRefresh = true;
  peer.expire();
  const subprocess = Bun.spawn(
    [
      process.execPath,
      resolve('apps/cli/index.ts'),
      'mcp',
      'list',
      '--json',
      '--home',
      options.home,
    ],
    { cwd: options.cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  cleanup.push(() => {
    if (subprocess.exitCode === null) subprocess.kill();
  });
  const [discovery, output, exit] = await Promise.all([
    app.mcp.discover('chief'),
    new Response(subprocess.stdout).text(),
    subprocess.exited,
  ]);
  expect(discovery).toMatchObject({ status: 'ready' });
  expect(exit).toBe(0);
  expect(output).toContain('"status":"ok"');
  expect(peer.counts.refresh).toBe(1);
  expect(peer.counts.refreshReplay).toBe(0);
  expect(readFileSync(join(options.home, 'state/oauth/chief.json'), 'utf8')).toContain(
    'fixture-refresh-1',
  );
});
