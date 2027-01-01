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
import { oldestSchemaVersion, runtimeSchemaVersion } from '@ovh/core';
import { createReleasedDatabase, migrationBackups } from '../fixtures/runtime-database';
import { nextVersion, openNextRelease } from '../fixtures/next-schema';

const nextRelease = resolve('tests/fixtures/next-schema.ts');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-migration-')));
  roots.push(home);
  const path = join(home, 'history.sqlite');
  return { home, path, args: [process.execPath, nextRelease, path] };
}

function version(path: string) {
  using db = new Database(path, { create: false });
  return db.query('PRAGMA user_version').get();
}

function transcript(path: string) {
  using db = new Database(path, { create: false });
  return db
    .query("SELECT json_extract(value,'$.text') AS text FROM transcript WHERE sequence=1")
    .all();
}

function upgrade(args: string[], env?: Record<string, string>) {
  return Bun.spawnSync(args, { env: { ...process.env, ...env }, stderr: 'pipe', stdout: 'pipe' });
}

function checkUpgrade(args: string[]) {
  const result = upgrade(args);
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
}

test('an upgrade backs up the database with its committed WAL content', () => {
  const { home, path, args } = fixture();
  using writer = createReleasedDatabase(path);
  writer.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    PRAGMA wal_checkpoint(TRUNCATE);
    UPDATE transcript SET value='{"text":"Last committed message"}' WHERE sequence=1;
  `);
  expect(statSync(path + '-wal').size).toBeGreaterThan(32);
  const restore = join(home, 'restore');
  mkdirSync(restore);
  const stale = join(restore, 'main-file-only.sqlite');
  copyFileSync(path, stale);
  expect(transcript(stale)).toEqual([{ text: 'Use PostgreSQL for the ledger.' }]);

  for (let i = 0; i < 2; i++) {
    checkUpgrade(args);
    expect(version(path)).toEqual({ user_version: nextVersion });
    expect(transcript(path)).toEqual([{ text: 'Last committed message' }]);
    const backups = migrationBackups(path);
    expect(backups).toHaveLength(1);
    expect(statSync(backups[0]!).mode & 0o777).toBe(0o600);
    const restored = join(restore, `restored-${i}.sqlite`);
    copyFileSync(backups[0]!, restored);
    expect(version(restored)).toEqual({ user_version: oldestSchemaVersion });
    expect(transcript(restored)).toEqual([{ text: 'Last committed message' }]);
    expect(existsSync(restored + '-wal')).toBe(false);
  }
});

test('parallel opens publish one backup even across several migration steps', async () => {
  const { path, args } = fixture();
  createReleasedDatabase(path).close();
  const results = await Promise.all(
    Array.from({ length: 3 }, async () => {
      const child = Bun.spawn(args, { stdout: 'ignore', stderr: 'pipe' });
      return { status: await child.exited, stderr: await new Response(child.stderr).text() };
    }),
  );
  expect(results).toEqual(Array.from({ length: 3 }, () => ({ status: 0, stderr: '' })));
  expect(version(path)).toEqual({ user_version: nextVersion });
  const backups = migrationBackups(path);
  expect(backups).toHaveLength(1);
  expect(version(backups[0]!)).toEqual({ user_version: oldestSchemaVersion });
});

test('a concurrent writer at the journal switch does not restart the upgrade', () => {
  const { path } = fixture();
  createReleasedDatabase(path).close();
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
    const db = openNextRelease(path);
    try {
      expect(switches).toBe(2);
      expect(db.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
      expect(db.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    } finally {
      db.close();
    }
  } finally {
    observed.mockRestore();
  }
  expect(version(path)).toEqual({ user_version: nextVersion });
  const backups = migrationBackups(path);
  expect(backups).toHaveLength(1);
  expect(version(backups[0]!)).toEqual({ user_version: oldestSchemaVersion });
});

test('an unwritable backup directory stops migration and a later start can retry', () => {
  const { path } = fixture();
  createReleasedDatabase(path).close();
  const original = readFileSync(path);
  const directory = path + '.backups';
  mkdirSync(directory);
  chmodSync(directory, 0o500);
  try {
    expect(() => openNextRelease(path)).toThrow(
      'Ensure this location is writable and has free space',
    );
    expect(version(path)).toEqual({ user_version: oldestSchemaVersion });
    expect(readFileSync(path)).toEqual(original);
    expect(migrationBackups(path)).toEqual([]);
  } finally {
    chmodSync(directory, 0o700);
  }
  openNextRelease(path).close();
  expect(version(path)).toEqual({ user_version: nextVersion });
  expect(migrationBackups(path)).toHaveLength(1);
});

test('a process killed inside a step leaves the old version and a new process completes it', () => {
  const { path, args } = fixture();
  createReleasedDatabase(path).close();
  const child = upgrade(args, { OVH_TEST_INTERRUPT_STEP: '1' });
  expect(child.signalCode).toBe('SIGKILL');
  // The released steps before the interrupted one are committed.
  expect(version(path)).toEqual({ user_version: runtimeSchemaVersion });
  {
    using db = new Database(path, { create: false });
    expect(db.query("SELECT name FROM sqlite_schema WHERE name='next_step'").get()).toBeNull();
  }
  expect(migrationBackups(path)).toHaveLength(1);
  checkUpgrade(args);
  expect(version(path)).toEqual({ user_version: nextVersion });
  expect(migrationBackups(path)).toHaveLength(2);
});

test('an interrupted snapshot stays unpublished and a new process completes the upgrade', () => {
  const { home, path, args } = fixture();
  createReleasedDatabase(path).close();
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
  const child = upgrade([args[0]!, '--preload', preload, ...args.slice(1)]);
  expect(child.signalCode).toBe('SIGKILL');
  expect(version(path)).toEqual({ user_version: oldestSchemaVersion });
  expect(migrationBackups(path)).toEqual([]);
  const partial = readdirSync(path + '.backups').find((name) => name.startsWith('.partial-'));
  expect(partial).toBeDefined();
  expect(version(join(path + '.backups', partial!, 'snapshot.sqlite'))).toEqual({
    user_version: oldestSchemaVersion,
  });
  checkUpgrade(args);
  expect(version(path)).toEqual({ user_version: nextVersion });
  expect(migrationBackups(path)).toHaveLength(1);
});
