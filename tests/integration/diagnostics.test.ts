import { client } from './live-tool-helper';
import { expect, mock, spyOn, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createToken, exportDiagnosticBundle, report } from '@ovh/server';
import { main } from '../../apps/cli';
import { openDatabase } from '../../packages/server/src/platform/database';
import {
  logLevel,
  processDiagnostics,
  runWithProcessDiagnostics,
} from '../../packages/server/src/platform/process-diagnostics';
import { secretStore } from '../../packages/server/src/platform/secrets';
import { startTestRuntime } from '../fixtures/runtime';

test('report bundle includes events, records, current configuration, version and doctor without credentials', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-diagnostics-'));
  const opts = { cwd: home, home, port: 0 };
  const key = 'fixture-plain-key-with-no-known-prefix-42';
  const env = 'OVH_TEST_DIAGNOSTIC_KEY';
  const prior = process.env[env];
  process.env[env] = key;
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
token_env="${env}"
[profile]
prompt="Example prompt"
[profile.live]
adapter="fake"
[profile.summary]
adapter="responses"
api_key="env:${env}"
`,
  );
  const runtime = startTestRuntime(opts);
  const stdout = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const id = runtime.store.events(0)[0]!.sessionId;
    runtime.store.transcript(id, {
      text: 'A basic idea',
      role: 'user',
      origin: 'voice',
      hearing: 'received',
    });
    await secretStore('env', { home }).get(env);
    const long = 'provider refused '.repeat(400) + key;
    runtime.store.diagnostic(id, 'live.error', { providerStatus: 429 }, 'message', long);
    const journal = runtime.store.events(0);
    const failure = journal.find((event) => event.type === 'live.error')!;
    expect(failure.data).toMatchObject({ providerStatus: 429, truncated: true });
    const text = journal
      .filter((event) => event.type === 'diagnostic.text')
      .map((event) => (event.data as { text: string }).text)
      .join('');
    expect(text).toBe(long.replace(key, '[redacted]'));
    expect(JSON.stringify(journal)).not.toContain(key);
    expect(journal.find(({ type }) => type === 'conversation.transcript')?.data).toMatchObject({
      text: 'A basic idea',
    });
    const token = createToken(opts, 'example');
    const invalid = 'synthetic-invalid-token-without-a-standard-shape';
    const headers = { authorization: `Bearer ${invalid}` };
    expect((await fetch(new URL('/v1/session', runtime.url), { headers })).status).toBe(401);
    expect((await fetch(new URL('/mcp', runtime.url), { headers })).status).toBe(401);
    expect(
      (
        await fetch(new URL('/mcp', runtime.url), {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: 'invalid',
        })
      ).status,
    ).toBe(400);
    const rejections = runtime.store.events(0).filter((event) => event.type === 'request.rejected');
    expect(rejections.map(({ data }) => data)).toMatchObject([
      {
        status: 401,
        path: '/v1/session',
        reason: 'Invalid bearer token',
      },
      {
        status: 401,
        path: '/mcp',
        reason: 'Invalid bearer token',
      },
    ]);
    expect(
      rejections
        .slice(0, 2)
        .every(({ data }) => typeof (data as { tokenDigest?: unknown }).tokenDigest === 'string'),
    ).toBe(true);
    const denied = await fetch(new URL('/v1/session', runtime.url), {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(denied.status).toBe(403);
    const refusal = runtime.store
      .events(0)
      .filter((event) => event.type === 'request.rejected')
      .at(-1)?.data;
    expect(refusal).toMatchObject({
      status: 403,
      path: '/v1/session',
      reason: 'Operation forbidden',
    });
    expect(typeof (refusal as { tokenId?: unknown }).tokenId).toBe('string');
    const db = openDatabase(join(home, 'state/runtime.sqlite'));
    try {
      // A prior runtime could have persisted a credential in an unstructured field.
      const legacy = { ...failure, type: 'legacy.error', data: { description: key } };
      db.query('INSERT INTO events(session_id,time,value) VALUES(?,?,?)').run(
        id,
        legacy.time,
        JSON.stringify(legacy),
      );
      db.query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)').run(
        'legacy',
        id,
        JSON.stringify({ data: { detail: key, authorization: token } }),
      );
    } finally {
      db.close();
    }
    runtime.close();
    const directory = join(home, 'bundle');
    const withoutSession = await exportDiagnosticBundle(
      opts,
      { ...report(opts, id), sessionId: null },
      directory,
    ).catch(String);
    expect(withoutSession).toContain('No session in report');
    await main(['report', id, '--home', home, '--port', '0', '--bundle', directory, '--json']);
    expect(readdirSync(directory).sort()).toEqual([
      'config.json',
      'doctor.json',
      'events.jsonl',
      'records.jsonl',
      'report.json',
      'version.json',
    ]);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    for (const file of readdirSync(directory)) {
      const path = join(directory, file);
      const content = readFileSync(path, 'utf8');
      expect(statSync(path).mode & 0o777).toBe(0o600);
      for (const credential of [key, token, invalid]) expect(content).not.toContain(credential);
    }
    const events = readFileSync(join(directory, 'events.jsonl'), 'utf8');
    for (const type of [
      'server.started',
      'server.stopped',
      'live.error',
      'diagnostic.text',
      'request.rejected',
      'legacy.error',
    ])
      expect(events).toContain(`"type":"${type}"`);
    expect(events).toContain('A basic idea');
    expect(readFileSync(join(directory, 'records.jsonl'), 'utf8')).toContain('[redacted]');
    expect(readFileSync(join(directory, 'config.json'), 'utf8')).toContain('Example prompt');
    expect(readFileSync(join(directory, 'version.json'), 'utf8')).toContain(id);
    expect(readFileSync(join(directory, 'doctor.json'), 'utf8')).toContain('Microphone.');
    const duplicate = await Promise.resolve(
      main(['report', id, '--home', home, '--bundle', directory]),
    ).catch(String);
    expect(duplicate).toContain('EEXIST');
  } finally {
    runtime.close();
    stdout.mockRestore();
    process.exitCode = 0;
    if (prior === undefined) delete process.env[env];
    else process.env[env] = prior;
    rmSync(home, { recursive: true, force: true });
  }
});

test('foreground process logs rotate and filter by level and credential', () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-process-log-'));
  try {
    const state = join(home, 'state');
    mkdirSync(state);
    const path = join(state, 'server.log');
    writeFileSync(path, 'x'.repeat(1024 * 1024));
    const { log } = processDiagnostics(home, 'warn');
    log('info', 'skip this');
    expect(statSync(path).size).toBe(1024 * 1024);
    log('warn', 'Provider rejected Authorization: Bearer synthetic-auth-value');
    expect(statSync(path + '.1').size).toBe(1024 * 1024);
    const content = readFileSync(path, 'utf8');
    expect(content).toContain('Provider rejected');
    expect(content).not.toContain('synthetic-auth-value');
    processDiagnostics(home, 'off').log('error', 'ignore this');
    expect(readFileSync(path, 'utf8')).toBe(content);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('browser control reports errors and audit lists changed fields without values', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-diagnostics-browser-'));
  const runtime = startTestRuntime({ cwd: home, home, port: 0 });
  const cleanups: (() => void)[] = [];
  try {
    const { ws } = await client(runtime.url, cleanups);
    const id = runtime.store.events(0)[0]!.sessionId;
    const { session } = runtime.store.snapshot(id, false);
    const logged = Promise.withResolvers<unknown>();
    const unsubscribe = runtime.store.subscribe((event) => {
      if (event.type === 'browser.error') logged.resolve(event.data);
    });
    try {
      ws.send(
        JSON.stringify({
          type: 'browser_error',
          kind: 'error',
          id: 'browser-1',
          part: 0,
          clientGen: session.clientGen,
          providerGen: session.providerGen,
          playbackEpoch: session.playbackEpoch,
          message: 'Cannot render output. Bearer fake-browser-credential',
        }),
      );
      expect(await logged.promise).toMatchObject({
        kind: 'error',
        id: 'browser-1',
        message: 'Cannot render output. [redacted]',
      });
    } finally {
      unsubscribe();
    }
    const url = new URL('/v1/settings/earcons', runtime.url);
    const changed = await fetch(url, {
      method: 'PUT',
      headers: { origin: url.origin, 'content-type': 'application/json' },
      body: '{"enabled":false}',
    });
    expect(changed.status).toBe(200);
    expect(runtime.store.events(0).find(({ type }) => type === 'config.changed')?.data).toEqual({
      fields: ['profile.earcons'],
    });
    expect(
      runtime.store.events(0).find(({ type }) => type === 'provider.opened')?.data,
    ).toMatchObject({
      transport: 'websocket',
      modalities: { input: [], output: [] },
    });
    const options = { cwd: home, home, port: 0 };
    const bundle = join(home, 'browser-bundle');
    await exportDiagnosticBundle(options, report(options, id), bundle);
    const events = readFileSync(join(bundle, 'events.jsonl'), 'utf8');
    expect(events).toContain('Cannot render output.');
    expect(events).not.toContain('fake-browser-credential');
  } finally {
    cleanups.reverse().forEach((close) => close());
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('startup failures capture console warnings and clean up before returning the error', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-diagnostics-startup-'));
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  const close = mock(() => {});
  try {
    const failure = await runWithProcessDiagnostics(
      { home, logLevel: logLevel('debug') },
      async (log, register) => {
        register(close);
        log('debug', 'Configuration loaded');
        console.warn('Bearer fake-warning-secret');
        console.error(new Error('Cannot start listener'), { component: 'listener' });
        await Promise.reject(new Error('Startup failed'));
      },
    ).catch(String);
    expect(failure).toContain('Startup failed');
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[redacted\]$/),
    );
    expect((error.mock.calls[0] ?? []).join(' ')).toContain('Error: Cannot start listener');
    expect(close).toHaveBeenCalledTimes(1);
    expect(() => logLevel('trace')).toThrow('--log-level requires');
    for (const level of ['info', 'warn', 'error', 'off'] as const)
      expect(logLevel(level)).toBe(level);
    const text = readFileSync(join(home, 'state/server.log'), 'utf8');
    for (const message of [
      'Configuration loaded',
      '[redacted]',
      'Error: Cannot start listener',
      "component: 'listener'",
      'diagnostics.test.ts',
      'Startup failed',
    ])
      expect(text).toContain(message);
    expect(text).not.toContain('fake-warning-secret');
  } finally {
    warn.mockRestore();
    error.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

test('both fatal process handlers record the cause, close the server and exit unsuccessfully', () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-diagnostics-crash-'));
  try {
    const script = resolve('tests/fixtures/diagnostic-crash.ts');
    for (const kind of ['uncaughtException', 'unhandledRejection']) {
      const child = Bun.spawnSync([process.execPath, script, home, kind]);
      expect(child.exitCode).toBe(1);
      expect(child.stdout.toString().trim()).toBe('stopped');
      expect(child.stderr.toString()).toContain(`${kind}: Failure with [redacted]`);
      const log = readFileSync(join(home, 'state/server.log'), 'utf8');
      expect(log).toContain(kind);
      expect(log).not.toContain('fake-crash-credential');
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
