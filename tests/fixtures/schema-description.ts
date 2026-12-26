import type { Database } from 'bun:sqlite';

/** Everything SQLite knows about the schema, comparable between two databases. */
export function describeSchema(db: Database) {
  const all = <T>(sql: string, ...values: string[]) => db.query(sql).all(...values) as T[];
  const objects = all<{ type: string; name: string; tbl_name: string; sql: string | null }>(
    'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name',
  );
  return {
    version: all('PRAGMA user_version'),
    objects: objects.map((object) => ({ ...object, sql: normalized(object.sql) })),
    tables: objects
      .filter(({ type }) => type === 'table')
      .map(({ name }) => ({
        name,
        columns: all('SELECT * FROM pragma_table_xinfo(?)', name),
        indexes: all<{ name: string }>(
          'SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name',
          name,
        ).map((index) => ({
          ...index,
          columns: all('SELECT * FROM pragma_index_xinfo(?)', index.name),
        })),
        foreignKeys: all(
          'SELECT "table", "from", "to", seq, on_update, on_delete, "match" FROM pragma_foreign_key_list(?) ORDER BY "table", "from", seq',
          name,
        ),
      })),
  };
}

// Collapses layout whitespace. No literal of the schema contains any.
function normalized(sql: string | null) {
  return sql?.replace(/\s+/g, ' ').replace(/ ?([(),]) ?/g, '$1') ?? null;
}
