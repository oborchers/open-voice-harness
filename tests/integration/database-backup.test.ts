import { Database } from 'bun:sqlite';
import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runtimeSchemaVersion } from '@ovh/core';
import { createRuntimeDatabase, migrationBackups } from '../fixtures/runtime-database';
import { openState } from '../../packages/server/src/bootstrap/tokens';

const cli = resolve('apps/cli/index.ts');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-migration-')));
  roots.push(home);
  const state = join(home, 'custom state');
  mkdirSync(state);
  writeFileSync(
    join(home, 'config.toml'),
    'config_version=1\nstate_path="custom state/history.sqlite"\n',
  );
  return {
    home,
    path: join(state, 'history.sqlite'),
    args: [process.execPath, cli, 'token', 'list', '--home', home],
  };
}

function version(path: string) {
  using db = new Database(path, { create: false });
  return db.query('PRAGMA user_version').get();
}

function transcript(path: string) {
  using db = new Database(path, { create: false });
  return db.query("SELECT json_extract(value,'$.text') AS text FROM transcript").all();
}

function checkTokenCommand(args: string[], home: string) {
  const result = Bun.spawnSync(args, { cwd: home, stderr: 'pipe', stdout: 'pipe' });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
}

test('the first token command backs up the configured database with committed WAL content', () => {
  const { home, path, args } = fixture();
  using writer = createRuntimeDatabase(path, 4);
  writer.exec(`
    INSERT INTO sessions VALUES ('session','folder','{}');
    INSERT INTO transcript (session_id,value,model_value) VALUES ('session','{"text":"Before"}','{}');
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    PRAGMA wal_checkpoint(TRUNCATE);
    UPDATE transcript SET value='{"text":"Last committed message"}';
  `);
  expect(statSync(path + '-wal').size).toBeGreaterThan(32);
  const restore = join(home, 'restore');
  mkdirSync(restore);
  const stale = join(restore, 'main-file-only.sqlite');
  copyFileSync(path, stale);
  expect(transcript(stale)).toEqual([{ text: 'Before' }]);

  for (let i = 0; i < 2; i++) {
    checkTokenCommand(args, home);
    expect(version(path)).toEqual({ user_version: runtimeSchemaVersion });
    expect(transcript(path)).toEqual([{ text: 'Last committed message' }]);
    expect(existsSync(join(home, 'state/runtime.sqlite'))).toBe(false);
    const backups = migrationBackups(path);
    expect(backups).toHaveLength(1);
    expect(statSync(backups[0]!).mode & 0o777).toBe(0o600);
    const restored = join(restore, `restored-${i}.sqlite`);
    copyFileSync(backups[0]!, restored);
    expect(version(restored)).toEqual({ user_version: 4 });
    expect(transcript(restored)).toEqual([{ text: 'Last committed message' }]);
    expect(existsSync(restored + '-wal')).toBe(false);
  }
});

test('parallel opens publish one backup even across several migration steps', async () => {
  const { home, path, args } = fixture();
  createRuntimeDatabase(path, 1).close();
  const results = await Promise.all(
    Array.from({ length: 3 }, async () => {
      const child = Bun.spawn(args, { cwd: home, stdout: 'ignore', stderr: 'pipe' });
      return { status: await child.exited, stderr: await new Response(child.stderr).text() };
    }),
  );
  expect(results).toEqual(Array.from({ length: 3 }, () => ({ status: 0, stderr: '' })));
  expect(version(path)).toEqual({ user_version: runtimeSchemaVersion });
  const backups = migrationBackups(path);
  expect(backups).toHaveLength(1);
  expect(version(backups[0]!)).toEqual({ user_version: 1 });
});

test('a concurrent writer at the journal switch does not restart the upgrade', () => {
  const { path } = fixture();
  createRuntimeDatabase(path, 1).close();
  using writer = new Database(path);
  const observed = spyOn(Database.prototype, 'exec');
  const exec = observed.getMockImplementation()!;
  let switches = 0;
  observed.mockImplementation(function (this: Database, sql, ...params) {
    if (this.filename !== path || sql !== 'PRAGMA journal_mode=WAL')
      return exec.call(this, sql, ...params);
    switches++;
    if (switches > 1) return exec.call(this, sql);
    // Let another opener reserve the database just as the first one switches journals.
    exec.call(writer, 'BEGIN IMMEDIATE');
    try {
      return exec.call(this, sql);
    } finally {
      exec.call(writer, 'COMMIT');
    }
  });
  try {
    const { db, store } = openState(path);
    try {
      expect(switches).toBe(2);
      expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      expect(db.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    } finally {
      store.close();
    }
  } finally {
    observed.mockRestore();
  }
  expect(version(path)).toEqual({ user_version: runtimeSchemaVersion });
  const backups = migrationBackups(path);
  expect(backups).toHaveLength(1);
  expect(version(backups[0]!)).toEqual({ user_version: 1 });
});

test('an unwritable backup directory stops migration and a later start can retry', () => {
  const { path } = fixture();
  createRuntimeDatabase(path, 4).close();
  const original = readFileSync(path);
  const directory = path + '.backups';
  mkdirSync(directory);
  chmodSync(directory, 0o500);
  try {
    expect(() => openState(path)).toThrow('Ensure this location is writable and has free space');
    expect(version(path)).toEqual({ user_version: 4 });
    expect(readFileSync(path)).toEqual(original);
    expect(migrationBackups(path)).toEqual([]);
  } finally {
    chmodSync(directory, 0o700);
  }
  openState(path).store.close();
  expect(version(path)).toEqual({ user_version: runtimeSchemaVersion });
  expect(migrationBackups(path)).toHaveLength(1);
});

test('an interrupted snapshot stays unpublished and a new process completes the upgrade', () => {
  const { home, path, args } = fixture();
  createRuntimeDatabase(path, 4).close();
  const preload = join(home, 'interrupt.ts');
  writeFileSync(
    preload,
    `import { Database } from 'bun:sqlite';
    const close = Database.prototype.close;
    Database.prototype.close = function (...args) {
      close.apply(this, args);
      process.kill(process.pid, 'SIGKILL');
    };`,
  );
  const child = Bun.spawnSync([args[0]!, '--preload', preload, ...args.slice(1)], {
    cwd: home,
    stderr: 'pipe',
  });
  expect(child.signalCode).toBe('SIGKILL');
  expect(version(path)).toEqual({ user_version: 4 });
  expect(migrationBackups(path)).toEqual([]);
  const partial = readdirSync(path + '.backups').find((name) => name.startsWith('.partial-'));
  expect(partial).toBeDefined();
  expect(version(join(path + '.backups', partial!, 'snapshot.sqlite'))).toEqual({
    user_version: 4,
  });
  checkTokenCommand(args, home);
  expect(version(path)).toEqual({ user_version: runtimeSchemaVersion });
  expect(migrationBackups(path)).toHaveLength(1);
});
