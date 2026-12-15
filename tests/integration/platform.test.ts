import { previousMessageRouting } from '../fixtures/message-access';
import { Database } from 'bun:sqlite';
import { afterEach, expect, test, spyOn } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  realpathSync,
  statSync,
  existsSync,
} from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { parseId, type Session } from '@ovh/core/contracts';
import { createToken, start } from '@ovh/server';
import { useFakeProfile } from '../fixtures/runtime';
import { createRuntimeDatabase, migrationBackups } from '../fixtures/runtime-database';
import { openDatabase } from '../../packages/server/src/platform/database';
import { absolute, globalFolder, folder } from '../../packages/server/src/platform/runtime';
import { bindPolicy } from '../../packages/server/src/ingress/security';
import { argumentsFor, main } from '../../apps/cli';
import { withoutGitEnvironment } from '../../scripts/environment';
import { run } from '../../scripts/run';
import { migrations } from '../../packages/core/src/migrations';

const roots: string[] = [];
afterEach(() => {
  roots.forEach((path) => rmSync(path, { recursive: true, force: true }));
  roots.length = 0;
});
function options() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-platform-'));
  roots.push(root);
  mkdirSync(join(root, 'global'));
  return { cwd: root, home: join(root, 'global'), port: 0 };
}
function statePath(config: ReturnType<typeof options>) {
  return join(config.home, 'state/runtime.sqlite');
}
function versionOneDatabase(config: ReturnType<typeof options>, fixture = 'v0.3.0') {
  const db = openDatabase(statePath(config));
  db.exec(
    readFileSync(new URL(`../fixtures/runtime-schema-${fixture}.sql`, import.meta.url), 'utf8'),
  );
  return db;
}
function normalizeSql(sql: string | null): string | null {
  // Collapse formatting whitespace without changing quoted identifiers or values.
  return (
    sql
      ?.replace(
        /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\])|\s+/g,
        (_match, quoted: string | undefined) => quoted ?? ' ',
      )
      .trim() ?? null
  );
}
function runtimeSchema(config: ReturnType<typeof options>) {
  const db = openDatabase(statePath(config));
  try {
    const objects = db
      .query('SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name')
      .all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
    return {
      version: db.query('PRAGMA user_version').get(),
      objects: objects.map((object) => ({ ...object, sql: normalizeSql(object.sql) })),
    };
  } finally {
    db.close();
  }
}
function expectFreshSchema(config: ReturnType<typeof options>) {
  const fresh = options();
  start(fresh).close();
  expect(runtimeSchema(config)).toEqual(runtimeSchema(fresh));
}
test('runtime paths and in-memory database stay behind the platform port', () => {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE probe(value TEXT)');
  db.query('INSERT INTO probe VALUES(?)').run('ok');
  expect(db.query('SELECT * FROM probe').get()).toEqual({ value: 'ok' });
  expect(db.query('SELECT * FROM probe').all()).toEqual([{ value: 'ok' }]);
  expect(db.transaction(() => 'committed')).toBe('committed');
  db.close();
  expect(absolute('~/state', '/unused')).toBe(join(homedir(), 'state'));
  expect(globalFolder()).toBe(join(homedir(), '.ovh'));
  expect(folder('.')).toBe(process.cwd());
});
test('startup stamps a new runtime database and reopens the same state', () => {
  const config = options();
  const cwd = realpathSync(config.cwd);
  const first = start(config);
  const sessionId = first.store.conversations.selected(cwd);
  first.close();
  expect(sessionId).toBeDefined();
  expect(existsSync(statePath(config) + '.backups')).toBe(false);
  const db = openDatabase(join(config.home, 'state/runtime.sqlite'));
  try {
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: migrations.length });
    expect(
      db.query("SELECT name FROM sqlite_schema WHERE name GLOB 'oauth_*' ORDER BY name").all(),
    ).toEqual([
      { name: 'oauth_clients' },
      { name: 'oauth_codes' },
      { name: 'oauth_families' },
      { name: 'oauth_key' },
      { name: 'oauth_tokens' },
      { name: 'oauth_tokens_family' },
    ]);
  } finally {
    db.close();
  }
  const reopened = start(config);
  try {
    expect(reopened.store.conversations.selected(cwd)).toBe(sessionId);
    expect(existsSync(statePath(config) + '.backups')).toBe(false);
  } finally {
    reopened.close();
  }
});
test('startup upgrades an existing version 1 database and preserves its conversation', () => {
  const config = options();
  const cwd = realpathSync(config.cwd);
  const id = parseId('ses', 'ses_00000000000000000000000001');
  const session: Session = {
    id,
    conversationId: conversationId(id),
    folder: cwd,
    state: 'created',
    clientGen: 0,
    providerGen: 0,
    backendGen: 0,
    playbackEpoch: 0,
  };
  const db = versionOneDatabase(config);
  try {
    db.query('INSERT INTO sessions VALUES(?,?,?)').run(id, cwd, JSON.stringify(session));
    db.query(
      'INSERT INTO conversations(session_id,title,created_at,activity_at) VALUES(?,?,?,?)',
    ).run(id, '', '2026-12-10T12:00:00Z', '2026-12-10T12:00:00Z');
    db.query('INSERT INTO selected_conversations VALUES(?,?)').run(cwd, id);
    const text = JSON.stringify({ role: 'user', text: 'Keep my conversation' });
    db.query('INSERT INTO transcript(session_id,value,model_value) VALUES(?,?,?)').run(
      id,
      text,
      text,
    );
  } finally {
    db.close();
  }
  const runtime = start(config);
  try {
    const selected = runtime.store.conversations.selected(cwd)!;
    expect(selected).toBe(id);
    expect(runtime.store.session(selected)).toEqual(session);
    expect(runtime.store.conversations.get(cwd, session.conversationId).title).toBe(
      'Keep my conversation',
    );
  } finally {
    runtime.close();
  }
  const backups = migrationBackups(statePath(config));
  expect(backups).toHaveLength(1);
  using snapshot = new Database(backups[0], { readonly: true });
  expect(snapshot.query('PRAGMA user_version').get()).toEqual({ user_version: 1 });
  expect(snapshot.query('SELECT id FROM sessions').all()).toEqual([{ id }]);
  const upgraded = openDatabase(statePath(config));
  try {
    expect(upgraded.query('PRAGMA user_version').get()).toEqual({
      user_version: migrations.length,
    });
    expect(
      upgraded
        .query(
          `
      SELECT name FROM sqlite_schema WHERE name IN
        ('records_open_mcp_tasks', 'session_questions', 'session_questions_open', 'transcript_voice_input') ORDER BY name
    `,
        )
        .all(),
    ).toEqual([{ name: 'records_open_mcp_tasks' }, { name: 'transcript_voice_input' }]);
  } finally {
    upgraded.close();
  }
});
test.each(['v0.3.0', 'v0.4.0', 'v0.5.0'])(
  '%s upgrades to the same SQL schema as a fresh runtime database',
  (fixture) => {
    const legacy = options();
    const original = versionOneDatabase(legacy, fixture);
    expect(original.query('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    original.close();
    start(legacy).close();
    expectFreshSchema(legacy);
  },
);
test('startup upgrades v0.4.0 with a manually added session questions table and index', () => {
  const config = options();
  const db = versionOneDatabase(config, 'v0.4.0');
  try {
    db.exec(`
      CREATE TABLE session_questions (
        reference TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        sender TEXT NOT NULL, question TEXT NOT NULL, reply_id TEXT, delivery_unknown INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX session_questions_open ON session_questions(session_id,reference) WHERE reply_id IS NULL;
    `);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 1 });
  } finally {
    db.close();
  }
  start(config).close();
  expectFreshSchema(config);
});
test('version 2 data keeps delivered text and removes the old session questions table', () => {
  const established = options();
  const cwd = realpathSync(established.cwd);
  const config = { ...options(), cwd };
  useFakeProfile(config);
  useFakeProfile(established);
  previousMessageRouting(established);
  const first = start(established);
  const id = first.messages.ports.sessionId;
  const message = first.messages.notify({
    text: 'Keep my answer',
    sender: 'worker',
    priority: 'pause',
  });
  first.close();
  mkdirSync(join(config.home, 'state'));
  {
    using db = createRuntimeDatabase(statePath(config), 2);
    db.query('ATTACH DATABASE ? AS established').run(statePath(established));
    db.exec(`
      INSERT INTO sessions SELECT * FROM established.sessions;
      INSERT INTO conversations (ordinal,session_id,title,title_open,created_at,activity_at)
        SELECT ordinal,session_id,title,title_open,created_at,activity_at FROM established.conversations;
      INSERT INTO selected_conversations SELECT * FROM established.selected_conversations;
      INSERT INTO records (id, session_id, value) SELECT id, session_id, value FROM established.records;
      INSERT INTO transcript SELECT * FROM established.transcript;
    `);
    db.query(
      "UPDATE records SET value=json_set(value,'$.data.in_reply_to','old-question') WHERE id=?",
    ).run(message.message.id);
  }
  const next = start(config);
  try {
    expect(next.store.conversations.selected(cwd)).toBe(id);
    const restored = next.messages.get(message.message.id);
    expect(restored.details.text).toBe('Keep my answer');
    expect(restored.details).not.toHaveProperty('in_reply_to');
  } finally {
    next.close();
  }
  expectFreshSchema(config);
});
test.each([0, migrations.length + 1])(
  'startup rejects schema version %i without changing the state',
  (version) => {
    const raw = options();
    const config = { ...raw, home: realpathSync(raw.home) };
    const path = join(config.home, 'state/runtime.sqlite');
    mkdirSync(join(config.home, 'state'));
    const db = new Database(path, { create: true, strict: true });
    try {
      db.exec(`PRAGMA user_version = ${version}; CREATE TABLE probe(value TEXT);`);
      db.exec("INSERT INTO probe VALUES('keep')");
      const original = readFileSync(path);
      const permissions = statSync(path).mode;
      const message = `Cannot open runtime state at ${path}: SQLite schema version ${version} is unsupported. Expected ${migrations.length}.`;
      expect(() => start(config)).toThrow(message);
      expect(() => createToken(config, 'test-agent')).toThrow(message);
      expect(readFileSync(path)).toEqual(original);
      expect(statSync(path).mode).toBe(permissions);
      expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: version });
      expect(db.query('SELECT name FROM sqlite_schema').all()).toEqual([{ name: 'probe' }]);
      expect(db.query('SELECT value FROM probe').get()).toEqual({ value: 'keep' });
      expect(existsSync(path + '.backups')).toBe(false);
    } finally {
      db.close();
    }
  },
);
test('configured environment tokens are consumed without entering effective config', async () => {
  const config = options();
  writeFileSync(
    join(config.home, 'config.toml'),
    'config_version=1\n[auth]\nmode="token"\ntoken_env="OVH_TEST_TOKEN"\n',
  );
  useFakeProfile(config);
  expect(() => start(config)).toThrow('missing');
  process.env['OVH_TEST_TOKEN'] = 'nonfunctional-test-token-' + '0'.repeat(32);
  let runtime: ReturnType<typeof start> | undefined;
  try {
    runtime = start({ ...config, fresh: true });
    const response = await fetch(runtime.url + 'v1/config/effective', {
      headers: { Authorization: `Bearer ${process.env['OVH_TEST_TOKEN']}` },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(process.env['OVH_TEST_TOKEN']);
  } finally {
    runtime?.close();
    delete process.env['OVH_TEST_TOKEN'];
  }
});
test('public URL policy rejects credentials, non-origin paths and insecure transport', () => {
  for (const public_url of [
    'https://user:pass@example.org',
    'https://example.org/path',
    'https://example.org?x=1',
    'https://example.org#hash',
  ]) {
    expect(() =>
      bindPolicy({ config_version: 1, auth: { mode: 'token' }, server: { public_url } }),
    ).toThrow('origin');
  }
  expect(() =>
    bindPolicy({
      config_version: 1,
      auth: { mode: 'token' },
      server: { public_url: 'http://example.org' },
    }),
  ).toThrow('HTTPS');
  expect(() =>
    bindPolicy({ config_version: 1, server: { public_url: 'ftp://localhost' } }),
  ).toThrow('protocol');
  expect(() =>
    bindPolicy({ config_version: 1, server: { public_url: 'http://localhost:1234' } }),
  ).not.toThrow();
  expect(() => bindPolicy({ config_version: 1, server: { host: '::1' } })).not.toThrow();
});
test('CLI parses all start options and supports trust and token commands', () => {
  expect(
    argumentsFor(
      [
        '--new',
        '--host',
        '127.0.0.1',
        '--port',
        '0',
        '--profile',
        'default',
        '--home',
        '/tmp/example',
      ],
      '/project',
    ),
  ).toEqual({
    cwd: '/project',
    fresh: true,
    host: '127.0.0.1',
    port: 0,
    profile: 'default',
    home: '/tmp/example',
  });
  expect(() => argumentsFor(['--unknown'], '/project')).toThrow('Unknown');
  expect(() => argumentsFor(['--host'], '/project')).toThrow('Missing');
  expect(() => main(['token', 'create'])).toThrow('Usage');
  const config = options();
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    void main(['trust', '--home', config.home]);
    void main(['token', 'create', 'test', '--transcript-verify', '--home', config.home]);
    void main(['token', 'list', '--home', config.home]);
    expect(output.mock.calls).toHaveLength(3);
    expect(String(output.mock.calls[1]?.[0]).length).toBeGreaterThan(32);
    expect(String(output.mock.calls[2]?.[0])).toEndWith('\ttest\ttranscript:verify');
    const id = String(output.mock.calls[2]?.[0]).split('\t')[0]!;
    const set = (value: string) =>
      main(['token', 'transcript-verify', id, value, '--home', config.home]);
    expect(() => set('maybe')).toThrow('on|off');
    void set('off');
    void main(['token', 'list', '--home', config.home]);
    expect(output.mock.calls[3]?.[0]).toBe(`${id}\ttest`);
    void set('on');
    void main(['token', 'list', '--home', config.home]);
    expect(output.mock.calls[4]?.[0]).toBe(`${id}\ttest\ttranscript:verify`);
    expect(output.mock.calls).toHaveLength(5);
  } finally {
    output.mockRestore();
  }
});

test('CLI starts in the working folder and releases the listener on shutdown', async () => {
  const config = options();
  const callbacks: (() => void)[] = [];
  const output = spyOn(console, 'log').mockImplementation(() => {});
  const once = spyOn(process, 'once').mockImplementation(
    (_signal: string | symbol, callback: (...args: never[]) => void) => {
      callbacks.push(callback);
      return process;
    },
  );
  const exit = spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('test exit');
  });
  try {
    await main(['--port', '0', '--home', config.home]);
    expect(String(output.mock.calls[0]?.[0])).toContain('http://127.0.0.1:');
    expect(callbacks).toHaveLength(2);
    expect(() => callbacks[0]!()).toThrow('test exit');
  } finally {
    once.mockRestore();
    exit.mockRestore();
    output.mockRestore();
  }
});

test('ovh executable starts from a folder, serves its config and exits on SIGTERM', async () => {
  const config = options();
  useFakeProfile(config);
  const child = Bun.spawn(
    [join(import.meta.dir, '../../apps/cli/index.ts'), '--port', '0', '--home', config.home],
    { cwd: config.cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  try {
    const reader = child.stdout.getReader();
    const first = await reader.read();
    const url = new TextDecoder().decode(first.value).trim();
    expect(url).toStartWith('http://127.0.0.1:');
    const snapshot = (await (await fetch(url + 'v1/session')).json()) as {
      session: { folder: string };
    };
    expect(snapshot.session.folder).toBe(folder(config.cwd));
    expect((await fetch(url + 'v1/config/effective')).status).toBe(200);
    child.kill('SIGTERM');
    expect(await child.exited).toBe(0);
    reader.releaseLock();
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await child.exited;
    }
  }
  const invalid = Bun.spawn(
    ['bun', join(import.meta.dir, '../../apps/cli/index.ts'), '--invalid'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  expect(await invalid.exited).toBe(1);
  expect(await new Response(invalid.stderr).text()).toContain('Unknown option: --invalid');
}, 10000);

test.each(['fresh Git config', 'existing hooks path'] as const)(
  'a frozen install preserves %s',
  async (scenario) => {
    const { cwd } = options();
    const manifest = (await Bun.file(join(import.meta.dir, '../../package.json')).json()) as {
      scripts: Record<string, string>;
    };
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({
        name: 'hook-install-fixture',
        private: true,
        scripts: manifest.scripts,
      }),
    );
    run(['git', 'init', '--quiet'], { cwd });
    if (scenario === 'existing hooks path')
      run(['git', 'config', '--local', 'core.hooksPath', '.custom-hooks'], { cwd });
    const gitConfig = Bun.file(join(cwd, '.git/config'));
    const before = await gitConfig.text();
    run(['bun', 'install', '--frozen-lockfile'], { cwd, quiet: true });
    expect(await gitConfig.text()).toBe(before);
  },
);

test('gate commands ignore the parent Git repository and configure their working folder', async () => {
  const victim = options();
  const target = options();
  const gitdir = join(victim.cwd, 'victim-gitdir');
  run(['git', 'init', '--quiet', '--separate-git-dir', gitdir], { cwd: victim.cwd });
  const victimConfig = Bun.file(join(gitdir, 'config'));
  const before = await victimConfig.text();
  const inherited = process.env['GIT_DIR'];
  try {
    process.env['GIT_DIR'] = gitdir;
    run(['git', 'init', '--quiet'], { cwd: target.cwd });
    run(['git', 'config', 'core.hooksPath', 'x'], { cwd: target.cwd });
    expect(await victimConfig.text()).toBe(before);
    expect(await Bun.file(join(target.cwd, '.git/config')).text()).toContain('hooksPath = x');
  } finally {
    if (inherited === undefined) delete process.env['GIT_DIR'];
    else process.env['GIT_DIR'] = inherited;
  }
});

test('child environments remove Git repository overrides and preserve other values', () => {
  const source = {
    GIT_DIR: '/victim/.git',
    GIT_WORK_TREE: '/victim',
    GIT_INDEX_FILE: '/victim/index',
    GIT_COMMON_DIR: '/victim/common',
    GIT_OBJECT_DIRECTORY: '/victim/objects',
    GIT_ALTERNATE_OBJECT_DIRECTORIES: '/victim/alternate',
    PATH: '/tools',
    OVH_COVERAGE_FILE: 'coverage/integration.json',
  };
  expect(withoutGitEnvironment(source)).toEqual({
    PATH: '/tools',
    OVH_COVERAGE_FILE: 'coverage/integration.json',
  });
  expect(source.GIT_DIR).toBe('/victim/.git');
});

test('local API bind failure releases the browser listener, and fixed ports survive restart', async () => {
  const config = options();
  const blocker = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response('occupied'),
  });
  const browser = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response('reserved'),
  });
  const port = browser.port!;
  const apiPort = blocker.port!;
  await browser.stop(true);
  writeFileSync(
    join(config.home, 'config.toml'),
    `config_version=1
[server]
api_scope="local"
api_port=${apiPort}
[auth]
mode="token"
`,
  );
  try {
    expect(() => start({ ...config, port })).toThrow();
  } finally {
    await blocker.stop(true);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const runtime = start({ ...config, port });
    try {
      expect(runtime.apiUrl).toBe(`http://127.0.0.1:${apiPort}/`);
      expect(runtime.config.origins['server.api_port']).toBe('global');
      expect((await fetch(runtime.apiUrl + 'mcp')).status).toBe(401);
      expect((await fetch(runtime.url + 'mcp')).status).toBe(404);
    } finally {
      runtime.close();
    }
  }
});

test('CLI prints the local API address separately and shuts down both listeners', async () => {
  const config = options();
  writeFileSync(
    join(config.home, 'config.toml'),
    'config_version=1\n[server]\napi_scope="local"\n[auth]\nmode="token"\n',
  );
  const callbacks: (() => void)[] = [];
  const output = spyOn(console, 'log').mockImplementation(() => {});
  const once = spyOn(process, 'once').mockImplementation(
    (_signal: string | symbol, callback: (...args: never[]) => void) => {
      callbacks.push(callback);
      return process;
    },
  );
  const exit = spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('test exit');
  });
  try {
    await main(['--port', '0', '--home', config.home]);
    const browser = String(output.mock.calls[0]?.[0]);
    const local = String(output.mock.calls[1]?.[0]);
    expect(local).toStartWith('Local API: http://127.0.0.1:');
    const api = local.slice('Local API: '.length);
    expect((await fetch(api + 'mcp')).status).toBe(401);
    expect((await fetch(browser + 'mcp')).status).toBe(404);
    expect(() => callbacks[0]!()).toThrow('test exit');
    expect(fetch(api)).rejects.toThrow();
    expect(fetch(browser)).rejects.toThrow();
  } finally {
    once.mockRestore();
    exit.mockRestore();
    output.mockRestore();
  }
});

test('unauthenticated loopback public_url keeps one listener unless local scope is explicit', async () => {
  const config = options();
  const path = join(config.home, 'config.toml');
  const text = 'config_version=1\n[server]\npublic_url="http://localhost:7878"\n';
  writeFileSync(path, text);
  useFakeProfile(config);
  const runtime = start(config);
  try {
    expect(runtime.config.values.server.api_scope).toBe('loopback');
    expect(runtime.apiUrl).toBeUndefined();
    expect((await fetch(runtime.url + 'v1/config/effective')).status).toBe(200);
  } finally {
    runtime.close();
  }
  writeFileSync(path, text + 'api_scope="local"\n');
  expect(() => start(config)).toThrow(
    'Authentication is required for local API scope (bearer token)',
  );
});
