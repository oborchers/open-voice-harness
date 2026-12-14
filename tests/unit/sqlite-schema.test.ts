import { expect, test } from 'bun:test';
import { migrations } from '../../packages/core/src/migrations';
import { initializeSchema, initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { database } from './helpers';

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
  expect(versions).toEqual(Array.from({ length: migrations.length }, (_, index) => index + 1));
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
    const registered = migrations[version - 1];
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
