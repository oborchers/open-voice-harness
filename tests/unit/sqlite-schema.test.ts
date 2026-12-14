import { expect, test } from 'bun:test';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { database } from './helpers';

const original = `
  CREATE TABLE notes (value TEXT NOT NULL);
  INSERT INTO notes VALUES ('keep');
  PRAGMA user_version = 1;
`;
const current = `
  CREATE TABLE notes (value TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general');
  CREATE INDEX notes_category ON notes(category);
`;
const steps = [
  "ALTER TABLE notes ADD COLUMN category TEXT NOT NULL DEFAULT 'general';",
  'CREATE INDEX notes_category ON notes(category);',
];

test('ordered SQLite migrations add a column to existing rows before indexing it', () => {
  const db = database();
  try {
    db.exec(original);
    initializeVersionedSchema(db, current, steps);
    initializeVersionedSchema(db, current, steps);
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 3 });
    expect(db.query('SELECT * FROM notes INDEXED BY notes_category').all()).toEqual([
      { value: 'keep', category: 'general' },
    ]);
  } finally {
    db.close();
  }
});

test('a failed SQLite migration rolls back earlier steps and leaves the version unchanged', () => {
  const db = database();
  try {
    db.exec(original);
    const invalidSteps = [steps[0]!, 'CREATE INDEX invalid ON notes(missing_column);'];
    expect(() => initializeVersionedSchema(db, current, invalidSteps)).toThrow('missing_column');
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    expect(db.query('SELECT * FROM notes').all()).toEqual([{ value: 'keep' }]);
  } finally {
    db.close();
  }
});
