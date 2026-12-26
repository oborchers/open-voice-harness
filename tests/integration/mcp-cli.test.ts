import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { McpClient } from '@ovh/tools';
import * as browserOpen from '../../packages/server/src/platform/browser-open';
import * as terminalInput from '../../packages/server/src/platform/secret-input';
import { mcpRuntime } from '../../packages/server/src/platform/mcp-runtime';
import { main } from '../../apps/cli/index';
import { cleanup, httpPeer, launch, put, workspace } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

function cliOAuth(options?: Parameters<typeof httpPeer>[0]) {
  const { root, cwd } = workspace();
  const home = join(root, '.ovh');
  const peer = httpPeer({ ...options, oauth: true });
  put(
    join(home, 'mcp.toml'),
    `config_version=1
[servers.chief]
transport="http"
oauth=true
url="${peer.url}"`,
  );
  const spawn = (...args: string[]) => {
    const child = Bun.spawn([process.execPath, resolve('apps/cli/index.ts'), 'mcp', ...args], {
      cwd,
      env: { ...process.env, HOME: root },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 8000,
    });
    cleanup.push(() => {
      if (child.exitCode === null) child.kill();
    });
    return child;
  };
  return { home, cwd, peer, spawn, login: () => spawn('login', 'chief', '--no-browser') };
}

test('two processes that renew one sign-in at the same time use the refresh token once', async () => {
  const { home, cwd, peer, spawn, login } = cliOAuth();
  const signIn = login();
  const { url } = await loginPrompt(signIn.stdout);
  expect((await fetch(url)).status).toBe(200);
  expect(await signIn.exited).toBe(0);
  const path = join(home, 'state/oauth/chief.json');
  const grant = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...grant, expiresAt: Date.now() + 60000 }), { mode: 0o600 });
  const initialized = peer.counts.initialize;
  const runtime = mcpRuntime(cwd, join(home, 'state'));
  // Both processes read the old sign-in and queue for the lock, held here until both are connected.
  const children = await runtime.withGrantLock('chief', AbortSignal.timeout(1000), async () => {
    const started = [spawn('list'), spawn('list')];
    const deadline = Date.now() + 6000;
    while (peer.counts.initialize < initialized + 2 && Date.now() < deadline) await Bun.sleep(10);
    expect(peer.counts.refresh).toBe(0);
    return started;
  });
  expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0]);
  expect(peer.counts.refresh).toBe(1);
  expect(peer.counts.refreshReplay).toBe(0);
  expect(readFileSync(path, 'utf8')).toContain('fixture-access-refreshed-1');
});

test.each(['ready', 'unavailable'])(
  'a renewal by one client leaves the request of a %s one in flight',
  async (state) => {
    const gate = Promise.withResolvers<void>();
    const arrived = Promise.withResolvers<void>();
    const { home, cwd, peer } = cliOAuth({
      callGate: gate.promise,
      onCall: () => arrived.resolve(),
    });
    const path = join(home, 'state/oauth/chief.json');
    const signIn = (expiresIn: number) =>
      put(
        path,
        JSON.stringify({
          resource: peer.url,
          client: { client_id: 'fixture-client' },
          tokens: {
            access_token: 'fixture-access-initial',
            refresh_token: 'fixture-refresh',
            token_type: 'Bearer',
            expires_in: 3600,
          },
          expiresAt: Date.now() + expiresIn,
        }),
      );
    signIn(3600000);
    const source = {
      name: 'chief',
      source: 'global' as const,
      config: { transport: 'http' as const, url: peer.url, oauth: true },
    };
    const runtime = mcpRuntime(cwd, join(home, 'state'));
    const [first, second] = [new McpClient(source, runtime), new McpClient(source, runtime)];
    cleanup.push(() => {
      first.close();
      second.close();
    });
    const signal = AbortSignal.timeout(5000);
    expect(await first.probe(signal)).toBe('ok');
    const held = first.call('echo', { text: 'held' }, signal);
    await arrived.promise;
    signIn(60000);
    expect(await second.probe(signal)).toBe('ok');
    while (!readFileSync(path, 'utf8').includes('refreshed') && !signal.aborted)
      await Bun.sleep(10);
    // A failed request beside the held one keeps the connection and marks it unavailable.
    first.status = state;
    expect(first.grantStatus()).toMatchObject({ signedIn: true });
    gate.resolve();
    expect(JSON.stringify(await held)).toContain('held');
    expect(peer.counts).toMatchObject({ refresh: 1, initialize: 2 });
  },
);

async function loginPrompt(stdout: ReadableStream<Uint8Array>) {
  const output = stdout.getReader();
  const decoder = new TextDecoder();
  const readLine = async () => {
    let line = '';
    while (!line.includes('\n')) {
      const chunk = await output.read();
      if (chunk.done) throw new Error('Login output ended before a complete line');
      line += decoder.decode(chunk.value, { stream: true });
    }
    return line;
  };
  const prefix = 'Open this URL to sign in: ';
  const prompt = await readLine();
  expect(prompt).toStartWith(prefix);
  return { url: new URL(prompt.slice(prefix.length).trim()), readLine };
}

test('OAuth login saves the default-home grant and exits while another CLI lists servers', async () => {
  const { home, cwd, spawn, login: startLogin } = cliOAuth({ fallbackResourceMetadata: true });
  const login = startLogin();
  const { url, readLine } = await loginPrompt(login.stdout);
  const response = await fetch(url);
  expect(await response.text()).toBe('Signed in to chief. You can close this tab.');
  const grant = join(home, 'state/oauth/chief.json');
  expect(readFileSync(grant, 'utf8')).toContain('"tokens"');

  const runtime = mcpRuntime(cwd, join(home, 'state'));
  const list = spawn('list', '--home', home);
  expect(
    await runtime.withGrantLock('chief', AbortSignal.timeout(1000), () => Promise.resolve('free')),
  ).toBe('free');
  const [listOutput, listExit, loginExit, loginOutput] = await Promise.all([
    new Response(list.stdout).text(),
    list.exited,
    login.exited,
    readLine(),
  ]);
  expect(listOutput).toBe('"chief"\thttp\tok\n');
  expect(listExit).toBe(0);
  expect(loginExit).toBe(0);
  expect(loginOutput).toStartWith('Signed in.');
  expect(await fetch(url.searchParams.get('redirect_uri')!).catch(() => undefined)).toBeUndefined();
}, 12000);

test('a busy grant reports a timeout to CLI logout and list', async () => {
  const { home, cwd, peer, spawn, login: startLogin } = cliOAuth();
  const login = startLogin();
  const { url } = await loginPrompt(login.stdout);
  expect((await fetch(url)).status).toBe(200);
  expect(await login.exited).toBe(0);
  peer.expire();

  const collect = async (child: ReturnType<typeof spawn>) => {
    const [exit, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exit, stdout, stderr };
  };
  const runtime = mcpRuntime(cwd, join(home, 'state'));
  await runtime.withGrantLock('chief', AbortSignal.timeout(1000), async () => {
    const [signOut, list] = await Promise.all([
      collect(spawn('logout', 'chief')),
      collect(spawn('list', '--json')),
    ]);
    const message = 'Timed out waiting for the OAuth grant lock';
    expect(signOut.exit).toBe(1);
    expect(signOut.stderr).toContain(message);
    expect(list.exit).toBe(0);
    expect(JSON.parse(list.stdout)).toMatchObject({
      servers: [{ name: 'chief', status: 'error' }],
      diagnostics: [expect.stringContaining(message)],
    });
  });
  const retry = spawn('list');
  expect(await new Response(retry.stdout).text()).toBe('"chief"\thttp\tok\n');
  expect(await retry.exited).toBe(0);
}, 12000);

test('interrupting the CLI during token exchange releases the lock and callback', async () => {
  const exchanging = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const {
    home,
    cwd,
    login: startLogin,
  } = cliOAuth({
    onToken: () => {
      exchanging.resolve();
      return release.promise;
    },
  });
  cleanup.push(release.resolve);
  const login = startLogin();
  const { url } = await loginPrompt(login.stdout);
  const callback = fetch(url).catch(() => undefined);
  await exchanging.promise;
  login.kill('SIGINT');
  expect(await login.exited).toBe(130);
  expect(await callback).toBeUndefined();

  const runtime = mcpRuntime(cwd, join(home, 'state'));
  const grant = await runtime.withGrantLock('chief', AbortSignal.timeout(1000), () =>
    Promise.resolve(runtime.readGrant('chief')),
  );
  expect(grant).not.toHaveProperty('tokens');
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
  const discover = () => app.mcp.load('chief');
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
  const confirmed = await fetch(auth);
  expect(confirmed.status).toBe(200);
  expect(await confirmed.text()).toBe('Signed in to chief. You can close this tab.');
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
  expect((await fetch(await next.link)).status).toBe(200);
  await next.pending;
  expect(peer.counts.register).toBe(1);
  expect(peer.counts.google).toBe(2);

  await run('list', '--json');
  const listing = JSON.parse(String(output.mock.lastCall?.[0])) as { servers: object[] };
  expect(listing.servers[0]).toEqual({ name: 'chief', transport: 'http', status: 'ok' });
  const callsBeforeLogout = peer.counts.call;
  await run('logout', 'chief');
  expect(existsSync(grant)).toBe(false);
  expect(await app.mcp.invoke('chief__echo', { text: 'after logout' })).toMatchObject({
    status: 'needs auth',
    delivery: 'not_sent',
  });
  expect(peer.counts.call).toBe(callsBeforeLogout);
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
  expect(run('login', 'missing')).rejects.toThrow('MCP server not found');
  expect(run('login', 'local')).rejects.toThrow('oauth = true');
  put(
    join(options.home, 'profiles/test/profile.toml'),
    'config_version=1\n[profile]\nmcp_servers=[]',
  );
  expect(run('login', 'local', '--profile', 'test')).rejects.toThrow('MCP server not found');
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
    onRefresh: () => bothRejected.promise,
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
  expect((await fetch(login.authorizationUrl)).status).toBe(200);
  expect(await app.mcp.load('chief')).toMatchObject({ status: 'ready' });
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
    app.mcp.load('chief'),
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

test('a refresh that fails for now is tried again, a rejected one needs a new sign-in', async () => {
  const options = workspace();
  let answer: 'ok' | 'down' | 'rejected' = 'ok';
  const peer = httpPeer({
    oauth: true,
    refreshResponse: () =>
      answer === 'down'
        ? new Response('Bad gateway', { status: 502 })
        : answer === 'rejected'
          ? Response.json({ error: 'invalid_grant' }, { status: 400 })
          : undefined,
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
  expect((await fetch(login.authorizationUrl)).status).toBe(200);
  expect(await app.mcp.load('chief')).toMatchObject({ status: 'ready' });
  const status = () => (app.mcp.list() as unknown as { status: string }[])[0]!.status;
  const call = async () => {
    const input = { name: 'chief__echo', arguments: '{"text":"hi"}' };
    return (await app.tools.invoke('mcp_call', input)).text;
  };
  expect(await call()).toContain('hi');

  peer.expire();
  answer = 'down';
  await call();
  expect(status()).not.toBe('needs auth');
  // The next call refreshes with the kept token.
  answer = 'ok';
  expect(await call()).toContain('hi');
  expect(status()).toBe('ready');
  expect(peer.counts.authorize).toBe(1);

  peer.expire();
  answer = 'rejected';
  await call();
  expect(status()).toBe('needs auth');
});

test('parallel service calls share a refresh even when the provider takes over three seconds', async () => {
  const { home, cwd, peer, login: startLogin } = cliOAuth({ onRefresh: () => Bun.sleep(3500) });
  const login = startLogin();
  const { url } = await loginPrompt(login.stdout);
  expect((await fetch(url)).status).toBe(200);
  expect(await login.exited).toBe(0);

  const runtime = mcpRuntime(cwd, join(home, 'state'));
  const connect = () => {
    const client = new McpClient(
      {
        name: 'chief',
        config: { transport: 'http', url: peer.url, oauth: true },
        source: 'global',
      },
      runtime,
    );
    cleanup.push(() => client.close());
    return client.freshCatalog(new AbortController().signal);
  };
  peer.expire();
  const [first, second] = await Promise.all([connect(), connect()]);
  expect(first).toHaveProperty('tools.0.name', 'echo');
  expect(second).toHaveProperty('tools.0.name', 'echo');
  expect(peer.counts.refresh).toBe(1);
  expect(peer.counts.refreshReplay).toBe(0);
}, 12000);

test('browser login retries discovery without scopes only after the provider rejects them', async () => {
  const options = workspace();
  const peer = httpPeer({ oauth: true, rejectDiscoveryScopes: true });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.chief]
transport="http"
oauth=true
url="${peer.url}"`,
  );
  const browser = spyOn(browserOpen, 'openBrowser').mockImplementation(async (url) => {
    expect((await fetch(url)).status).toBe(200);
  });
  const output = spyOn(console, 'log').mockImplementation(() => {});
  cleanup.push(
    () => browser.mockRestore(),
    () => output.mockRestore(),
  );
  await main(['mcp', 'login', 'chief', '--home', options.home]);
  expect(browser).toHaveBeenCalledTimes(1);
  expect(peer.counts.register).toBe(2);
  expect(peer.counts.token).toBe(1);
});

test('manual browser mode accepts the loopback redirect via hidden terminal input', async () => {
  const options = workspace();
  const peer = httpPeer({ oauth: true });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.chief]
transport="http"
oauth=true
url="${peer.url}"`,
  );
  const link = Promise.withResolvers<string>();
  const output = spyOn(console, 'log').mockImplementation((message: string) => {
    if (message.startsWith('Open this URL to sign in: '))
      link.resolve(message.slice('Open this URL to sign in: '.length));
  });
  const tty = spyOn(terminalInput, 'interactiveTerminal').mockReturnValue(true);
  const input = spyOn(terminalInput, 'terminalInput').mockImplementation(async (_prompt, echo) => {
    expect(echo).toBe(false);
    const broker = await fetch(await link.promise, { redirect: 'manual' });
    const google = await fetch(broker.headers.get('location')!, { redirect: 'manual' });
    return google.headers.get('location')!;
  });
  cleanup.push(
    () => tty.mockRestore(),
    () => input.mockRestore(),
    () => output.mockRestore(),
  );
  const login = () => main(['mcp', 'login', 'chief', '--no-browser', '--home', options.home]);
  await login();
  expect(peer.counts.token).toBe(1);
  expect(output).toHaveBeenCalledWith(
    'Signed in. The running service uses this grant on its next MCP request.',
  );
  input.mockResolvedValue('https://unrelated.example/callback?code=unused');
  expect(login()).rejects.toThrow('OAuth callback was rejected');
  expect(peer.counts.token).toBe(1);
  await peer.stop();
  expect(login()).rejects.toThrow('Could not start OAuth');
});

test('logout while a browser is open prevents a late callback from restoring access', async () => {
  const options = workspace();
  const peer = httpPeer({ oauth: true });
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
  await main(['mcp', 'logout', 'chief', '--home', options.home]);
  expect((await fetch(login.authorizationUrl)).status).toBe(400);
  expect(peer.counts.token).toBe(0);
  expect(await app.mcp.load('chief')).toMatchObject({ status: 'needs auth' });
});

test('abandoned registrations and busy callback ports cannot block a new login', async () => {
  const options = workspace();
  const peer = httpPeer({ oauth: true });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.chief]
transport="http"
oauth=true
url="${peer.url}"`,
  );
  const app = launch(options);
  const startLogin = async () => {
    const login = (await app.mcp.login('chief')) as { authorizationUrl: string };
    const authorization = new URL(login.authorizationUrl);
    const callback = new URL(authorization.searchParams.get('redirect_uri')!);
    return { authorization, callback };
  };
  const abandoned = await startLogin();
  abandoned.callback.searchParams.set('state', abandoned.authorization.searchParams.get('state')!);
  abandoned.callback.searchParams.set('error', 'access_denied');
  expect((await fetch(abandoned.callback)).status).toBe(400);
  const next = await startLogin();
  expect((await fetch(next.authorization)).status).toBe(200);
  expect(peer.counts.register).toBe(2);

  const occupied = Bun.serve({
    hostname: '127.0.0.1',
    port: Number(next.callback.port),
    fetch: () => new Response(null, { status: 404 }),
  });
  cleanup.push(() => {
    void occupied.stop(true);
  });
  const previousGrant = readFileSync(join(options.home, 'state/oauth/chief.json'), 'utf8');
  const retry = await startLogin();
  expect(retry.callback.port).not.toBe(next.callback.port);
  expect(readFileSync(join(options.home, 'state/oauth/chief.json'), 'utf8')).toBe(previousGrant);
  expect((await fetch(retry.authorization)).status).toBe(200);
  expect(peer.counts.register).toBe(3);
  expect(await app.mcp.load('chief')).toMatchObject({ status: 'ready' });
});
