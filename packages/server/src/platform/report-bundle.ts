import { Database } from 'bun:sqlite';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { diagnosticSecrets } from './diagnostic-secrets';

export function writeBundle(
  directory: string,
  state: { path: string; session: string },
  metadata: Record<string, unknown>,
): void {
  mkdirSync(directory, { mode: 0o700 });
  const db = new Database(state.path, { readonly: true, strict: true });
  try {
    db.transaction(() => {
      writeRows(
        directory,
        'events',
        db.query('SELECT value FROM events WHERE session_id=? ORDER BY seq').iterate(state.session),
      );
      writeRows(
        directory,
        'records',
        db.query('SELECT value FROM records WHERE session_id=? ORDER BY id').iterate(state.session),
      );
    })();
    for (const [name, value] of Object.entries(metadata))
      withFile(directory, `${name}.json`, (fd) =>
        writeSync(fd, JSON.stringify(diagnosticSecrets.data(value), null, 2) + '\n'),
      );
  } finally {
    db.close();
  }
}

function writeRows(directory: string, name: string, rows: Iterable<unknown>): void {
  withFile(directory, `${name}.jsonl`, (fd) => {
    for (const { value } of rows as Iterable<{ value: string }>) {
      const row = diagnosticSecrets.data(JSON.parse(value));
      writeSync(fd, JSON.stringify(row) + '\n');
    }
  });
}

function withFile(directory: string, name: string, write: (fd: number) => void): void {
  const fd = openSync(join(directory, name), 'wx', 0o600);
  try {
    write(fd);
  } finally {
    closeSync(fd);
  }
}
