import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { Database } from 'bun:sqlite';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { doctor, start } from '@ovh/server';
import { runtimeSchemaVersion } from '@ovh/core';
import { main } from '../../apps/cli';
import { version } from '../../package.json';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { closeOnTermination } from '../../packages/server/src/platform/listener';
import { runningServer } from '../../packages/server/src/platform/server-lock';
import { secretStore } from '../../packages/server/src/platform/secrets';
import { lookedToday } from '../fixtures/releases';

const cleanup: Array<() => void> = [];
const cli = resolve('apps/cli/index.ts');
const key = 'fixture-command-key';
const catalog = 'https://api.openai.com/v1/models';
const geminiCatalog = 'https://generativelanguage.googleapis.com/v1beta/models';
const listed = { data: [{ id: 'gpt-live-1.2' }, { id: 'gpt-6-luna' }] };

// A key in the developer's shell would add the question about it.
beforeEach(() => {
  env('OPENAI_API_KEY', undefined);
  env('GEMINI_API_KEY', undefined);
});

afterEach(() => {
  cleanup.reverse().forEach((close) => close());
  cleanup.length = 0;
  process.exitCode = 0;
});

function home() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-setup-cli-')));
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function env(name: string, value: string | undefined) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  cleanup.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

function browserStub(root: string) {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const name of ['open', 'xdg-open']) {
    const target = join(bin, name);
    copyFileSync('tests/fixtures/browser-launcher.sh', target);
    chmodSync(target, 0o700);
  }
  const marker = join(root, 'opened');
  env('PATH', bin);
  env('OVH_BROWSER_MARKER', marker);
  return marker;
}

function ttyChoice(choice: string, secret: string, useVariable = '') {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode(raw: boolean) {
      input.isRaw = raw;
    },
    pause() {},
    resume() {},
  });
  Object.defineProperty(process, 'stdin', { value: input, configurable: true });
  const output = spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    if (String(chunk).includes('Choose the service for voice, text, titles and summaries'))
      queueMicrotask(() => input.emit('data', Buffer.from(choice + '\r')));
    if (String(chunk).endsWith('from this environment? [Y/n]: '))
      queueMicrotask(() => input.emit('data', Buffer.from(useVariable + '\r')));
    if (String(chunk) === 'Secret: ')
      queueMicrotask(() => input.emit('data', Buffer.from(secret + '\r')));
    return true;
  });
  cleanup.push(() => {
    output.mockRestore();
    Object.defineProperty(process, 'stdin', original);
  });
  return { input, output };
}

function logs() {
  const output = spyOn(console, 'log').mockImplementation(() => {});
  cleanup.push(() => output.mockRestore());
  return () => output.mock.calls.flat().join('\n');
}

function catalogMock(respond: (url: string, headers: Headers) => Response) {
  const requests: string[] = [];
  const realFetch = fetch;
  const fixtureFetch = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    requests.push(url);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(url.includes(key)).toBe(false);
    return Promise.resolve(respond(url, new Headers(init?.headers)));
  };
  const mock = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(fixtureFetch, { preconnect: realFetch.preconnect }),
  );
  cleanup.push(() => mock.mockRestore());
  return requests;
}

function commands(path: string, command: string[] = []) {
  if (!command.length) lookedToday(path);
  return [process.execPath, cli, ...command, '--home', path, '--port', '0'];
}

test('empty homes start without a browser in a pipe and open it at an interactive terminal', async () => {
  const root = home();
  const marker = browserStub(root);
  const piped = Bun.spawn(commands(join(root, 'piped')), { stdout: 'pipe', stderr: 'pipe' });
  try {
    const reader = piped.stdout.getReader();
    let output = '';
    while (!output.includes('run ovh setup.')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(await new Response(piped.stderr).text());
      output += new TextDecoder().decode(chunk.value);
    }
    reader.releaseLock();
    expect(output).toContain('Setup needed. Open http://127.0.0.1:');
    expect(existsSync(marker)).toBe(false);
  } finally {
    piped.kill('SIGTERM');
    await piped.exited;
  }

  for (const [mode, flags, message] of [
    ['suppressed', ['--no-open'], 'Setup needed. Open '],
    ['interactive', [], 'Setup needed, opening '],
  ] as const) {
    const ready = Promise.withResolvers<string>();
    let output = '';
    await using terminal = new Bun.Terminal({
      data(_term, data) {
        output += new TextDecoder().decode(data);
        const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output.split(message)[1] ?? '')?.[0];
        if (url) ready.resolve(url);
      },
    });
    const interactive = Bun.spawn([...commands(join(root, mode)), ...flags], {
      terminal,
      env: process.env,
    });
    const timeout = setTimeout(() => ready.reject(new Error(output || 'No startup output')), 3000);
    try {
      const url = await ready.promise;
      expect(await (await fetch(url + '/v1/setup')).json()).toMatchObject({
        status: 'setup_required',
      });
      if (flags.length) {
        expect(output).not.toContain('Setup needed, opening');
        expect(existsSync(marker)).toBe(false);
      } else {
        for (let attempt = 0; attempt < 30 && !existsSync(marker); attempt++) await Bun.sleep(20);
        expect(readFileSync(marker, 'utf8').trim()).toBe(url);
      }
    } finally {
      clearTimeout(timeout);
      interactive.kill('SIGTERM');
      await interactive.exited;
    }
  }
});

test('interactive startup path prints the setup URL before launching the browser', async () => {
  const path = home();
  const marker = browserStub(path);
  const output = logs();
  const callbacks: (() => void)[] = [];
  const once = spyOn(process, 'once').mockImplementation(
    (_signal: string | symbol, callback: (...args: never[]) => void) => {
      callbacks.push(callback);
      return process;
    },
  );
  const exit = spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('test exit');
  });
  const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  ttyChoice('', '');
  try {
    lookedToday(path);
    await main(['--home', path, '--port', '0']);
    const opened = readFileSync(marker, 'utf8').trim();
    expect(output()).toBe(`Setup needed, opening ${opened}`);
    expect(await (await fetch(opened + '/v1/setup')).json()).toMatchObject({
      status: 'setup_required',
    });
  } finally {
    if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    if (callbacks[0]) expect(() => callbacks[0]!()).toThrow('test exit');
    once.mockRestore();
    exit.mockRestore();
  }
});

test('the setup command hides the key in a real terminal and handles cancellation', async () => {
  const finished = Promise.withResolvers<void>();
  let output = '';
  let chose = false;
  let entered = false;
  await using terminal = new Bun.Terminal({
    data(term, data) {
      output += new TextDecoder().decode(data);
      if (
        !chose &&
        output.includes('Choose the service for voice, text, titles and summaries [1]:')
      ) {
        chose = true;
        term.write('1\r');
      } else if (!entered && output.includes('Secret: ')) {
        entered = true;
        term.write(key + '\u0003');
      }
      if (output.includes('Secret input cancelled')) finished.resolve();
    },
  });
  const path = home();
  const child = Bun.spawn(commands(path, ['setup']), { terminal, env: process.env });
  const timer = setTimeout(() => {
    finished.resolve();
    child.kill('SIGKILL');
  }, 3000);
  try {
    expect(await child.exited).toBe(1);
    await finished.promise;
    expect(output).toContain('Choose the service for voice, text, titles and summaries [1]: 1');
    expect(output).toContain('Secret input cancelled');
    expect(output).not.toContain(key);
    expect(existsSync(join(path, 'server.lock'))).toBe(false);
  } finally {
    clearTimeout(timer);
  }
});

test('terminal setup sends both providers through the local setup API and writes an isolated profile', async () => {
  env('NODE_ENV', 'production');
  env('DBUS_SESSION_BUS_ADDRESS', 'fixture-ignored-by-keychain-mock');
  const nativeSet = spyOn(Bun.secrets, 'set').mockResolvedValue(undefined);
  const nativeGet = spyOn(Bun.secrets, 'get').mockImplementation(({ name }) =>
    Promise.resolve(nativeSet.mock.calls.find(([entry]) => entry.name === name)?.[0].value ?? null),
  );
  cleanup.push(() => {
    nativeSet.mockRestore();
    nativeGet.mockRestore();
  });
  const output = logs();
  const requests = catalogMock((url, headers) => {
    if (url === catalog) {
      expect(headers.get('Authorization')).toBe('Bearer ' + key);
      return Response.json({ data: [{ id: 'gpt-live-1.1' }] });
    }
    expect(url).toBe(geminiCatalog);
    expect(headers.get('x-goog-api-key')).toBe(key);
    return Response.json({
      models: [
        { name: 'models/gemini-live-1', supportedGenerationMethods: ['bidiGenerateContent'] },
      ],
    });
  });
  for (const [choice, provider] of [
    ['', 'gpt-live'],
    ['2', 'gemini-live'],
  ]) {
    const path = home();
    const previousCleanup = cleanup.length;
    const { output: prompt, input } = ttyChoice(choice!, key);
    await main(['setup', '--home', path]);
    if (provider === 'gpt-live')
      expect(output()).toContain(
        'Your account does not list GPT-Live 1.2. Using GPT-Live 1.1; you can change this in Settings.',
      );
    expect(input.isRaw).toBe(false);
    expect(prompt.mock.calls.flat().join('')).not.toContain(key);
    expect(output()).toContain('API key stored in the keychain');
    expect(output()).not.toContain(key);
    const profile = readFileSync(join(path, 'profiles/default/profile.toml'), 'utf8');
    expect(profile).toContain(`secret:${provider}.setup.`);
    expect(profile).not.toContain(key);
    expect(existsSync(join(path, 'server.lock'))).toBe(false);
    expect(cleanup).toHaveLength(previousCleanup + 1);
    cleanup.pop()!();
    await main(['setup', '--home', path]);
    if (provider === 'gpt-live')
      expect(output()).toContain(
        'Your account does not list GPT-Live 1.2. Using GPT-Live 1.1; you can change this in Settings.',
      );
    expect(output()).toContain('Setup is already complete');
  }
  expect(requests).toEqual([catalog, geminiCatalog]);
});

async function setupFails(path: string, message: string): Promise<void> {
  const result = await Promise.resolve(main(['setup', '--home', path])).then(
    () => 'setup succeeded',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(result).toContain(message);
}

test('terminal setup reports errors from the shared API and refuses to open a second server', async () => {
  const path = home();
  catalogMock(() => new Response(null, { status: 401 }));
  const { output } = ttyChoice('9', key);
  await setupFails(path, 'Invalid choice');
  output.mockRestore();
  ttyChoice('', key);
  await setupFails(path, 'The provider rejected the API key');
  expect(existsSync(join(path, 'profiles'))).toBe(false);
  const active = start({ cwd: path, home: path, port: 0 });
  cleanup.push(() => active.close());
  await setupFails(path, 'Stop it, then rerun ovh setup');
  expect(await (await fetch(active.url + 'v1/setup')).json()).toMatchObject({
    status: 'setup_required',
  });
});

test('the CLI prints the checkout version without starting the server', async () => {
  const output = logs();
  await main(['--version']);
  expect(output()).toBe(version);
});

test('doctor checks an empty home, the microphone hint, and the bind ports without a key', async () => {
  const path = home();
  const requests = catalogMock((url, headers) => {
    expect(url).toBe(catalog);
    expect(headers.has('Authorization')).toBe(false);
    return new Response(null, { status: 401 });
  });
  const output = logs();
  await main(['doctor', '--home', path, '--port', '0']);
  expect(process.exitCode).toBe(1);
  expect(output()).toContain('Configuration has no Live provider');
  expect(output()).toContain('API key storage is not configured');
  expect(output()).toContain('is reachable');
  expect(output()).toContain('Microphone');
  expect(output()).toContain('Browser can bind');
  expect(requests).toEqual([catalog]);
  expect(existsSync(join(path, 'state'))).toBe(false);
});

function expectFailure(checks: Awaited<ReturnType<typeof doctor>>, message: string): void {
  expect(
    checks
      .filter(({ status }) => status === 'FAIL')
      .map((check) => check.message)
      .join('\n'),
  ).toContain(message);
}

test('doctor distinguishes a rejected key, missing model, forbidden list, and unavailable provider', async () => {
  const path = home();
  writeFileSync(
    join(path, 'config.toml'),
    `config_version=1
[profile]
secret_store="file"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="secret:fixture"
`,
  );
  let response = () => Response.json(listed);
  catalogMock((url, headers) => {
    expect(url).toBe(catalog);
    expect(headers.get('Authorization')).toBe('Bearer ' + key);
    return response();
  });
  await secretStore('file', { home: path }).set('fixture', key);
  const output = logs();
  await main(['doctor', '--home', path, '--port', '0']);
  expect(process.exitCode).toBe(0);
  expect(output()).toContain('API key found in a private file');
  expect(output()).toContain('listed the configured Live model');
  expect(output()).toContain('listed the text model gpt-6-luna');
  expect(output()).not.toContain(key);
  const options = { cwd: path, home: path, port: 0 };
  for (const [status, message] of [
    [401, 'rejected the API key'],
    [403, 'denied model listing'],
    [503, 'Could not load'],
  ] as const) {
    response = () => new Response(null, { status });
    expectFailure(await doctor(options), message);
  }
  response = () => Response.json({ data: [{ id: 'gpt-live-1.1' }] });
  expectFailure(await doctor(options), 'Select GPT-Live 1.1');
  response = () => Response.json({ data: [{ id: 'gpt-live-1.2' }] });
  expectFailure(await doctor(options), 'did not list the text model gpt-6-luna');
  response = () => Response.json(listed);
  const settings = settingsPath(path, path, 'default');
  mkdirSync(join(path, 'state/settings'), { recursive: true });
  writeFileSync(
    settings,
    `[live.adapters.gpt-live]
configVersion=1
[live.adapters.gpt-live.values]
model="gpt-live-1"
`,
  );
  expectFailure(await doctor(options), 'did not list the configured Live model');
});

test('doctor checks the text model on the voice key and only the ones that are used', async () => {
  const path = home();
  const config = (profile: string) =>
    writeFileSync(
      join(path, 'config.toml'),
      `config_version=1
[profile]
secret_store="file"
${profile}
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live.secrets]
api_key="secret:fixture"
`,
    );
  const models = (...names: string[]) =>
    Response.json({
      models: names.map((name) => ({
        name: `models/${name}`,
        supportedGenerationMethods: ['bidiGenerateContent', 'generateContent'],
      })),
    });
  let answers: (() => Response)[] = [];
  const requests = catalogMock(() => answers.shift()!());
  await secretStore('file', { home: path }).set('fixture', key);
  const options = { cwd: path, home: path, port: 0 };
  const text = async () =>
    (await doctor(options)).filter(({ message }) => message.includes('text model'));
  const live = () => models('gemini-live-1');

  config('');
  answers = [live, () => models('gemini-live-1', 'gemini-helium')];
  expect(await text()).toEqual([
    { status: 'OK', message: 'Google Gemini Live listed the text model gemini-helium.' },
  ]);
  answers = [live, () => models('gemini-live-1')];
  expect(await text()).toMatchObject([{ status: 'FAIL' }]);
  answers = [live, () => new Response(null, { status: 503 })];
  expect(await text()).toEqual([
    {
      status: 'FAIL',
      message: 'Could not load the text model list. Check the network and provider status.',
    },
  ]);

  // With titles and summaries off, typed replies still need the text model.
  config(`conversation_titles=false
[profile.summary]
enabled=false`);
  const before = requests.length;
  answers = [live, () => models('gemini-live-1', 'gemini-helium')];
  expect(await text()).toMatchObject([{ status: 'OK' }]);
  expect(requests).toHaveLength(before + 2);
});

test('doctor reports a missing database table without repairing it', async () => {
  const path = home();
  const statePath = join(path, 'runtime.sqlite');
  writeFileSync(join(path, 'config.toml'), 'config_version=1\nstate_path="runtime.sqlite"');
  catalogMock(() => new Response(null, { status: 503 }));
  const options = { cwd: path, home: path, port: 0 };
  expect(await doctor(options)).toContainEqual({
    status: 'INFO',
    message: 'Runtime database does not exist yet. Start OVH to create it.',
  });
  expect(existsSync(statePath)).toBe(false);
  start(options).close();
  const healthy = await doctor(options);
  expect(
    healthy.some(
      ({ status, message }) =>
        status === 'OK' && message.startsWith('Runtime database matches schema version'),
    ),
  ).toBe(true);
  using db = new Database(statePath);
  db.exec(`
    DROP TABLE oauth_key;
    DROP INDEX events_session_seq;
    DROP INDEX sessions_folder;
    ALTER TABLE sessions DROP COLUMN folder;
    PRAGMA user_version=0;
  `);
  const checks = await doctor(options);
  for (const finding of [
    'missing table oauth_key',
    'missing index events_session_seq on events',
    'missing index sessions_folder on sessions',
    'missing column sessions.folder',
    'version 0, expected',
    'Restore a healthy backup',
  ])
    expectFailure(checks, finding);
  expect(db.query("SELECT name FROM sqlite_schema WHERE name='oauth_key'").get()).toBeNull();
  expect(db.query("SELECT name FROM sqlite_schema WHERE name='sessions_folder'").get()).toBeNull();
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 0 });
});

test('doctor points an older database to v0.14.0 and leaves it untouched', async () => {
  const path = home();
  const statePath = join(path, 'runtime.sqlite');
  writeFileSync(join(path, 'config.toml'), 'config_version=1\nstate_path="runtime.sqlite"');
  catalogMock(() => new Response(null, { status: 503 }));
  const options = { cwd: path, home: path, port: 0 };
  using db = new Database(statePath);
  db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY); PRAGMA user_version=12');
  const checks = await doctor(options);
  expectFailure(checks, 'SQLite schema version 12 is too old');
  expectFailure(checks, 'Start OVH v0.14.0 once');
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 12 });
  db.exec('PRAGMA user_version=999');
  const newer = await doctor(options);
  expectFailure(newer, `version 999, expected ${runtimeSchemaVersion}`);
  expectFailure(newer, 'Upgrade OVH to a version that supports this database');
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 999 });
});

test('doctor names the failed checks for invalid config, missing credentials and a busy API port', async () => {
  const path = home();
  const config = join(path, 'config.toml');
  const options = { cwd: path, home: path, port: 0 };
  writeFileSync(config, 'not valid TOML');
  expectFailure(await doctor(options), 'Configuration is invalid');
  const busy = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  cleanup.push(() => {
    void busy.stop(true);
  });
  writeFileSync(
    config,
    `config_version=1
[server]
api_scope="local"
api_port=${busy.port}
[auth]
mode="token"
[profile]
secret_store="file"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="secret:missing"
`,
  );
  catalogMock(() => new Response(null, { status: 503 }));
  const checks = await doctor(options);
  for (const message of [
    'Local API cannot bind',
    'API key missing from a private file',
    'could not be reached',
  ])
    expectFailure(checks, message);
  mkdirSync(join(path, 'secrets'));
  writeFileSync(join(path, 'secrets', Buffer.from('missing').toString('hex') + '.secret'), key, {
    mode: 0o644,
  });
  expectFailure(await doctor(options), 'Could not read the API key from a private file');
});

test('setup reports private file fallback and requires a local terminal for new keys', async () => {
  const path = home();
  const nonInteractive = Bun.spawn(commands(path, ['setup']), {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timeout = setTimeout(() => nonInteractive.kill('SIGKILL'), 3000);
  try {
    expect(await nonInteractive.exited).toBe(1);
    expect(await new Response(nonInteractive.stderr).text()).toContain('requires a terminal');
  } finally {
    clearTimeout(timeout);
  }
  await setupFails(path, 'requires a terminal');
  const publicHome = home();
  writeFileSync(
    join(publicHome, 'config.toml'),
    'config_version=1\n[server]\npublic_url="http://localhost:7878"\n',
  );
  await setupFails(publicHome, 'Disable the public URL');

  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  cleanup.push(() => Object.defineProperty(process, 'platform', platform));
  env('NODE_ENV', 'production');
  env('DBUS_SESSION_BUS_ADDRESS', undefined);
  const output = logs();
  ttyChoice('', key);
  catalogMock((url, headers) => {
    expect(url).toBe(catalog);
    expect(headers.get('Authorization')).toBe('Bearer ' + key);
    return Response.json(listed);
  });
  await main(['setup', '--home', path]);
  expect(output()).toContain('API key stored in a private file');
  expect(output()).toContain('The Linux keychain is unavailable');
  expect(output()).not.toContain(key);
  expect(readFileSync(join(path, 'profiles/default/profile.toml'), 'utf8')).toContain(
    'secret_store = "file"',
  );
});

for (const [choice, variable, provider, reply] of [
  ['', 'OPENAI_API_KEY', 'gpt-live', listed],
  [
    '2',
    'GEMINI_API_KEY',
    'gemini-live',
    {
      models: [
        { name: 'models/gemini-live-1', supportedGenerationMethods: ['bidiGenerateContent'] },
      ],
    },
  ],
] as const) {
  test(`setup offers ${variable} and saves its reference without the value`, async () => {
    const path = home();
    const { output: prompts } = ttyChoice(choice, '');
    env(variable, key);
    const output = logs();
    catalogMock(() => Response.json(reply));
    await main(['setup', '--home', path]);
    const profile = readFileSync(join(path, 'profiles/default/profile.toml'), 'utf8');
    expect(profile).toContain(`adapter = "${provider}"`);
    expect(profile).toContain(`api_key = "env:${variable}"`);
    expect(output()).toContain(`OVH reads the API key from ${variable}.`);
    const shown = prompts.mock.calls.flat().join('') + output();
    expect(shown).not.toContain('Secret: ');
    expect(shown + profile).not.toContain(key);
  });
}

test('setup asks for another key when the environment one is declined', async () => {
  const path = home();
  ttyChoice('', key, 'n');
  env('OPENAI_API_KEY', 'fixture-environment-key');
  const bodies: unknown[] = [];
  const send = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        bodies.push(JSON.parse(init!.body as string));
        return Promise.reject(new Error('offline'));
      },
      { preconnect: fetch.preconnect },
    ),
  );
  cleanup.push(() => send.mockRestore());
  await setupFails(path, 'Could not complete local setup');
  expect(bodies).toEqual([{ provider: 'gpt-live', key }]);
  ttyChoice('', key, 'maybe');
  env('OPENAI_API_KEY', 'fixture-environment-key');
  await setupFails(path, 'Invalid choice');
  expect(send).toHaveBeenCalledTimes(1);
});

test('setup sends its key directly to loopback and reports a transport failure safely', async () => {
  const path = home();
  ttyChoice('', key);
  const send = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        expect(url).toBeInstanceOf(URL);
        expect((url as URL).hostname).toBe('127.0.0.1');
        expect(init).toMatchObject({ method: 'POST', proxy: false, redirect: 'error' });
        return Promise.reject(new Error(key));
      },
      { preconnect: fetch.preconnect },
    ),
  );
  cleanup.push(() => send.mockRestore());
  await setupFails(path, 'Could not complete local setup');
  expect(send).toHaveBeenCalledTimes(1);
  expect(existsSync(join(path, 'server.lock'))).toBe(false);
});

test('setup releases its home lock on an operating-system SIGTERM', async () => {
  const path = home();
  const prompted = Promise.withResolvers<void>();
  let output = '';
  await using terminal = new Bun.Terminal({
    data(_term, data) {
      output += new TextDecoder().decode(data);
      if (output.includes('Choose the service for voice, text, titles and summaries [1]: '))
        prompted.resolve();
    },
  });
  const child = Bun.spawn(commands(path, ['setup']), { terminal, env: process.env });
  const timer = setTimeout(() => prompted.reject(new Error(output || 'No setup prompt')), 3000);
  try {
    await prompted.promise;
    expect(existsSync(join(path, 'server.lock'))).toBe(true);
    child.kill('SIGTERM');
    expect(await child.exited).toBe(143);
    expect(existsSync(join(path, 'server.lock'))).toBe(false);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
});

test('setup termination handlers close the runtime and can be removed', () => {
  const exits: (string | number | null | undefined)[] = [];
  const exit = spyOn(process, 'exit').mockImplementation((code) => {
    exits.push(code);
    throw new Error('test exit');
  });
  let closed = 0;
  const original = process.listeners('SIGINT');
  const remove = closeOnTermination(() => closed++);
  try {
    const interrupt = process.listeners('SIGINT').at(-1)!;
    const terminate = process.listeners('SIGTERM').at(-1)!;
    expect(() => interrupt('SIGINT')).toThrow('test exit');
    expect(() => terminate('SIGTERM')).toThrow('test exit');
    expect(closed).toBe(2);
    expect(exits).toEqual([130, 143]);
  } finally {
    remove();
    exit.mockRestore();
  }
  expect(process.listeners('SIGINT')).toEqual(original);
});

test('doctor reports the matching OVH listener and separate API port as running', async () => {
  const path = home();
  const config = join(path, 'config.toml');
  writeFileSync(
    config,
    `config_version=1
[server]
api_scope="local"
[auth]
mode="token"
[profile.live]
adapter="fake"
`,
  );
  const runtime = start({ cwd: path, home: path, port: 0 });
  cleanup.push(() => runtime.close());
  const browserPort = Number(new URL(runtime.url).port);
  const apiPort = Number(new URL(runtime.apiUrl!).port);
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace(
      'api_scope="local"',
      `api_scope="local"\napi_port=${apiPort}`,
    ),
  );
  const options = { cwd: path, home: path, port: browserPort };
  const diagnostics = await doctor(options);
  expect(diagnostics.filter(({ status }) => status === 'FAIL')).toEqual([]);
  for (const label of ['Browser', 'Local API'])
    expect(
      diagnostics.find(({ message }) => message.startsWith(`${label}: OVH already running`)),
    ).toEqual({
      status: 'INFO',
      message: `${label}: OVH already running (PID ${process.pid}). Use this instance or stop it before starting another.`,
    });
  const otherHome = home();
  // Keep the foreign-home probe local instead of checking a hosted provider.
  writeFileSync(
    join(otherHome, 'config.toml'),
    'config_version=1\n[profile.live]\nadapter="fake"\n',
  );
  expectFailure(await doctor({ ...options, home: otherHome }), 'Browser cannot bind');
  expect(await runningServer(path, { host: '127.0.0.1', port: apiPort })).toBeUndefined();
});

test('doctor verifies owner identity without clearing stale or malformed locks', async () => {
  const path = home();
  const lock = join(path, 'server.lock');
  const foreign = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('other') });
  cleanup.push(() => {
    void foreign.stop(true);
  });
  const target = { host: '127.0.0.1', port: foreign.port! };
  const owner = {
    pid: process.pid,
    id: 'foreign-claim',
    url: foreign.url.toString(),
    port: foreign.port,
  };
  for (const data of ['{', JSON.stringify(owner), JSON.stringify({ ...owner, pid: 2147483647 })]) {
    writeFileSync(lock, data);
    expect(await runningServer(path, target)).toBeUndefined();
    expect(readFileSync(lock, 'utf8')).toBe(data);
  }
});

test('the retired reply bridge setting is ignored and reported once without its value', async () => {
  const path = home();
  const config = 'config_version=1\n[auth]\nreply_bridge_token_id="fixture-retired-setting"\n';
  writeFileSync(join(path, 'config.toml'), config);
  mkdirSync(join(path, 'profiles/default'), { recursive: true });
  writeFileSync(
    join(path, 'profiles/default/profile.toml'),
    config + '[profile.live]\nadapter="fake"',
  );
  const options = { cwd: path, home: path, port: 0 };
  const log = spyOn(console, 'warn').mockImplementation(() => {});
  cleanup.push(() => log.mockRestore());
  const warning = 'Ignoring removed auth.reply_bridge_token_id. Remove it from the configuration.';
  const runtime = start(options);
  try {
    expect(runtime.config.values.auth).not.toHaveProperty('reply_bridge_token_id');
    expect(log.mock.calls).toEqual([[warning]]);
  } finally {
    runtime.close();
  }
  const checks = await doctor(options);
  expect(checks.filter(({ message }) => message.includes('reply_bridge_token_id'))).toEqual([
    { status: 'WARN', message: warning },
  ]);
  expect(JSON.stringify(checks)).not.toContain('fixture-retired-setting');
  expect(readFileSync(join(path, 'config.toml'), 'utf8')).toBe(config);
});
