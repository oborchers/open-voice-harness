import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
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

  const link = Promise.withResolvers<string>();
  output.mockImplementation((message: string) => {
    if (message.startsWith('Open this URL to sign in: '))
      link.resolve(message.slice('Open this URL to sign in: '.length));
  });
  const pending = run('login', 'chief', '--no-open');
  const auth = await link.promise;
  expect(peer.counts.register).toBe(1);
  expect(existsSync(grant)).toBe(false);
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
  put(join(options.home, 'mcp.toml'), 'fixture-secret=invalid');
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => warn.mockRestore());
  await run('list');
  expect(warn.mock.calls.flat()).toEqual(['MCP global: invalid mcp.toml']);
});
