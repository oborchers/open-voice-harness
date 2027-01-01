import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import {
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
import { join } from 'node:path';
import { conversationId, oldestSchemaVersion, runtimeSchemaVersion } from '@ovh/core';
import { openState } from '../../packages/server/src/bootstrap/tokens';
import { createReleasedDatabase, migrationBackups } from '../fixtures/runtime-database';
import { describeSchema } from '../fixtures/schema-description';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});
function folder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-baseline-')));
  roots.push(root);
  return root;
}

function contents(path: string) {
  using db = new Database(path, { create: false });
  const tables = db
    .query("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all() as { name: string }[];
  return {
    schema: describeSchema(db),
    rows: tables.map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all()]),
  };
}

test('a database that v0.14.0 created is upgraded with a backup and keeps its content', () => {
  const path = join(folder(), 'runtime.sqlite');
  const released = createReleasedDatabase(path);
  released.exec('PRAGMA journal_mode=WAL');
  released.close();
  const before = contents(path);

  const { store } = openState(path);
  try {
    const id = store.conversations.selected('/tmp/ovh-example')!;
    expect(store.conversations.get('/tmp/ovh-example', conversationId(id)).title).toBe(
      'Use PostgreSQL for the ledger.',
    );
    expect(store.conversation.pending(id).map(({ text }) => text)).toEqual([
      'Use PostgreSQL for the ledger.',
      'I will keep that decision.',
    ]);
  } finally {
    store.close();
  }

  const after = contents(path);
  expect(after.schema.version).toEqual([{ user_version: runtimeSchemaVersion }]);
  const added = new Map(after.rows as [string, object[]][]);
  for (const [name, rows] of before.rows as [string, object[]][]) {
    // The event log gains the folder column. Its counter is checked with the others.
    const now =
      name === 'events'
        ? added.get(name)!.map((row) => {
            const { folder, ...old } = row as { folder: unknown };
            expect(folder).toBeNull();
            return old;
          })
        : added.get(name);
    if (name === 'sqlite_sequence') for (const row of rows) expect(now).toContainEqual(row);
    else expect(now).toEqual(rows);
  }
  const [backup, ...others] = migrationBackups(path);
  expect(others).toEqual([]);
  expect(contents(backup!)).toEqual(before);
});

// The files a database consists of. The -shm file is the shared memory index that SQLite rebuilds.
const files = (path: string) =>
  ['', '-wal', '-journal'].map((suffix) =>
    existsSync(path + suffix) ? readFileSync(path + suffix) : undefined,
  );

/** Copies a database while its writer is still open, as a killed process would leave it. */
function leftBehind(write: (db: Database) => void): string {
  const root = folder();
  const source = join(root, 'source.sqlite');
  const path = join(root, 'runtime.sqlite');
  using db = createReleasedDatabase(source);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
  write(db);
  for (const suffix of ['', '-wal']) copyFileSync(source + suffix, path + suffix);
  return path;
}

const states = {
  'with a rollback journal': (version: number) => {
    const path = join(folder(), 'runtime.sqlite');
    using db = createReleasedDatabase(path);
    db.exec(`PRAGMA user_version=${version}`);
    return path;
  },
  'with a closed write-ahead log': (version: number) => {
    const path = join(folder(), 'runtime.sqlite');
    using db = createReleasedDatabase(path);
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA user_version=${version}`);
    return path;
  },
  'with a log that a killed process left': (version: number) =>
    leftBehind((db) => db.exec(`PRAGMA user_version=${version}`)),
};

test.each(Object.entries(states))(
  'an older database %s is rejected and left untouched',
  (_, create) => {
    for (const version of [1, oldestSchemaVersion - 1]) {
      const path = create(version);
      const before = files(path);
      expect(() => openState(path)).toThrow(
        `Cannot open runtime state at ${path}: SQLite schema version ${version} is too old`,
      );
      expect(() => openState(path)).toThrow('Start OVH v0.14.0 once');
      // Whole lines: a copied command must not carry punctuation that sh would take along.
      expect(() => openState(path)).toThrow(
        '\n  curl -LsSf https://github.com/oborchers/open-voice-harness/releases/download/v0.14.0/ovh-installer.sh | sh -s -- --version v0.14.0 --prefix /tmp/ovh-0.14.0\n',
      );
      expect(() => openState(path)).toThrow(/\n {2}\/tmp\/ovh-0\.14\.0\/bin\/ovh$/);
      expect(files(path)).toEqual(before);
      expect(existsSync(path + '.backups')).toBe(false);
    }
  },
);

test('the version that a killed process committed only to its log counts', () => {
  const root = folder();
  const path = join(root, 'runtime.sqlite');
  const source = join(root, 'source.sqlite');
  {
    using db = createReleasedDatabase(source);
    db.exec('PRAGMA user_version=20; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    db.exec(`PRAGMA user_version=${runtimeSchemaVersion}`);
    for (const suffix of ['', '-wal']) copyFileSync(source + suffix, path + suffix);
  }
  openState(path).store.close();
  expect(contents(path).schema.version).toEqual([{ user_version: runtimeSchemaVersion }]);
  expect(migrationBackups(path)).toEqual([]);
});

test('a file that is no database keeps the error of SQLite', () => {
  const path = join(folder(), 'state', 'runtime.sqlite');
  mkdirSync(join(path, '..'));
  writeFileSync(path, 'not a database, only some text that is long enough to fill a header block');
  expect(() => openState(path)).toThrow('file is not a database');
});
