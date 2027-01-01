import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { oldestSchemaVersion, runtimeSchemaVersion } from '@ovh/core';
import { migrations } from '../../packages/core/src/migrations';
import { initializeSchema, initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { describeSchema } from '../fixtures/schema-description';
import { database, port } from './helpers';

const original = {
  version: 1,
  sql: "CREATE TABLE notes (value TEXT NOT NULL); INSERT INTO notes VALUES ('keep');",
};
const addCategory = {
  version: 2,
  sql: "ALTER TABLE notes ADD COLUMN category TEXT NOT NULL DEFAULT 'general';",
};
const indexCategory = { version: 3, sql: 'CREATE INDEX notes_category ON notes(category);' };

test('the SQLite migration register lists every numbered module in order', async () => {
  const versions = migrations.map(({ version }) => version);
  expect(versions).toEqual(versions.map((_, index) => oldestSchemaVersion + index));
  expect(versions.at(-1)).toBe(runtimeSchemaVersion);
  const modules = [...new Bun.Glob('[0-9][0-9][0-9].ts').scanSync('packages/core/src/migrations')];
  expect(modules.sort()).toEqual(
    versions.map((version) => String(version).padStart(3, '0') + '.ts'),
  );
  for (const file of modules) {
    const version = Number(file.slice(0, 3));
    const module = (await import(`../../packages/core/src/migrations/${file}`)) as Record<
      string,
      unknown
    >;
    const registered = migrations[version - oldestSchemaVersion];
    expect(registered?.version).toBe(version);
    expect(Object.values(module)).toContain(registered);
  }

  const db = database();
  try {
    initializeSchema(db);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: versions.at(-1) });
  } finally {
    db.close();
  }
});

test('a new database has the schema that an upgrade from v0.14.0 reaches', () => {
  const released = new Database(':memory:', { strict: true });
  const fresh = new Database(':memory:', { strict: true });
  try {
    released.exec(readFileSync('tests/fixtures/runtime-v0.14.0.sql', 'utf8'));
    for (const db of [released, fresh]) initializeSchema(port(db));
    expect(describeSchema(fresh)).toEqual(describeSchema(released));
    expect(fresh.query('SELECT * FROM retention').all()).toEqual([{ singleton: 1, floor: 0 }]);
  } finally {
    released.close();
    fresh.close();
  }
});

test('an empty database starts at the first step and continues through the later ones', () => {
  const db = database();
  try {
    initializeVersionedSchema(db, [
      { ...original, version: 5 },
      { ...addCategory, version: 6 },
    ]);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 6 });
    expect(db.query('SELECT * FROM notes').all()).toEqual([{ value: 'keep', category: 'general' }]);
  } finally {
    db.close();
  }
});

test.each([-1, 4, 7])(
  'a database at version %i outside the steps is rejected unchanged',
  (found) => {
    const db = database();
    try {
      db.exec(`CREATE TABLE probe (value TEXT); PRAGMA user_version=${found}`);
      expect(() =>
        initializeVersionedSchema(db, [
          { ...original, version: 5 },
          { ...addCategory, version: 6 },
        ]),
      ).toThrow(`SQLite schema version ${found} is unsupported. Expected 6.`);
      expect(db.query('SELECT name FROM sqlite_schema').all()).toEqual([{ name: 'probe' }]);
      expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: found });
    } finally {
      db.close();
    }
  },
);

test('production SQLite schema creation stays inside the numbered migration modules', async () => {
  const sources = ['packages/*/src', 'apps', 'scripts'].flatMap((root) => [
    ...new Bun.Glob(`${root}/**/*.{cts,mts,ts,tsx,cjs,mjs,js,sql}`).scanSync('.'),
  ]);
  expect(sources).toContain('packages/core/src/sqlite-schema.ts');
  const migration =
    /^(packages\/core\/src\/migrations\/\d{3}|packages\/server\/src\/platform\/migrations\/001-hearing-capture)\.ts$/;
  const schemaCreation =
    /\bCREATE\s+(?:(?:TEMP(?:ORARY)?|UNIQUE|VIRTUAL)\s+)?(?:TABLE|INDEX|TRIGGER)\b/i;
  const violations: string[] = [];
  for (const path of sources) {
    if (/(?:^|\/)(?:node_modules|dist)\//.test(path) || migration.test(path)) continue;
    // The word index of recall lives in memory only, so no stored schema changes with it.
    if (path === 'packages/server/src/platform/recall-index.ts') continue;
    if (schemaCreation.test(await Bun.file(path).text())) violations.push(path);
  }
  expect(violations).toEqual([]);
});

test('ordered SQLite migrations add a column to existing rows before indexing it', () => {
  const db = database();
  try {
    initializeVersionedSchema(db, [original]);
    const steps = [original, addCategory, indexCategory];
    initializeVersionedSchema(db, steps);
    initializeVersionedSchema(db, steps);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 3 });
    expect(db.query('SELECT * FROM notes INDEXED BY notes_category').all()).toEqual([
      { value: 'keep', category: 'general' },
    ]);
  } finally {
    db.close();
  }
});

test('a failed SQLite migration rolls back its writes and resumes after the last committed version', () => {
  const db = database();
  try {
    const invalid = {
      version: 3,
      sql: "INSERT INTO notes VALUES ('rollback', 'test'); CREATE INDEX invalid ON notes(missing_column);",
    };
    expect(() => initializeVersionedSchema(db, [original, addCategory, invalid])).toThrow(
      'missing_column',
    );
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 2 });
    expect(db.query('SELECT * FROM notes').all()).toEqual([{ value: 'keep', category: 'general' }]);
    initializeVersionedSchema(db, [original, addCategory, indexCategory]);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 3 });
    expect(db.query('SELECT * FROM notes INDEXED BY notes_category').all()).toEqual([
      { value: 'keep', category: 'general' },
    ]);
  } finally {
    db.close();
  }
});
