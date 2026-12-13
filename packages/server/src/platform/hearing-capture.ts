import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HearingCapture, HearingChunk, SessionId } from '@ovh/core/contracts';
import { exportHearingFiles } from './hearing-export';

const schema = `
  PRAGMA secure_delete=ON;
  CREATE TABLE chunks (
    id INTEGER PRIMARY KEY,
    session TEXT NOT NULL,
    received REAL NOT NULL,
    source TEXT NOT NULL,
    generation INTEGER NOT NULL,
    segment INTEGER,
    metadata TEXT NOT NULL,
    pcm BLOB NOT NULL
  );
  CREATE INDEX chunks_window ON chunks(session, received);
  CREATE INDEX chunks_segment ON chunks(session, source, generation, segment);
  CREATE TABLE exported (session TEXT PRIMARY KEY);
`;

function capturePath(home: string): string {
  return join(home, 'hearing-capture', 'capture.sqlite');
}

function open(path: string, create: boolean): Database {
  const db = new Database(path, { create, strict: true });
  db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;');
  return db;
}

export function startHearingCapture(
  home: string,
  seconds: number,
): HearingCapture & { close(): void } {
  const directory = join(home, 'hearing-capture');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const path = capturePath(home);
  const db = open(path, true);
  try {
    chmodSync(path, 0o600);
    db.exec(schema);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  } catch (error) {
    db.close();
    clear(path);
    throw error;
  }
  return capture(db, seconds, () => clear(path));
}

/** Call only while holding the server lock for this home. */
export function discardHearingCapture(home: string): void {
  clear(capturePath(home));
}

function clear(path: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, { force: true });
}

function capture(
  db: Database,
  seconds: number,
  dispose: () => void,
): HearingCapture & { close(): void } {
  const exported = db.query('SELECT 1 FROM exported WHERE session=?');
  const prune = db.query('DELETE FROM chunks WHERE session=? AND received<?');
  const source = db.query(
    "SELECT metadata FROM chunks WHERE session=? AND source='relay' AND generation=? AND segment=?",
  );
  const insert = db.query(`
    INSERT INTO chunks(session, received, source, generation, segment, metadata, pcm)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `);
  const enabled = (id: SessionId) => !closed && !failed && !exported.get(id);
  const append = db.transaction((id: SessionId, chunk: HearingChunk, pcm: Buffer) => {
    if (!enabled(id)) return;
    const metadata: Partial<HearingChunk> = { ...chunk };
    delete metadata.pcm;
    if (chunk.source === 'worklet' && chunk.sourceSegment !== undefined) {
      const row = source.get(id, chunk.providerGen, chunk.sourceSegment) as {
        metadata: string;
      } | null;
      if (row) {
        const { responseId, turnId } = JSON.parse(row.metadata) as HearingChunk;
        if (responseId !== undefined) metadata.responseId = responseId;
        if (turnId !== undefined) metadata.turnId = turnId;
      }
    }
    insert.run(
      id,
      chunk.receivedAtMs,
      chunk.source,
      chunk.providerGen,
      chunk.sourceSegment ?? null,
      JSON.stringify(metadata),
      pcm,
    );
    if (seconds > 0) prune.run(id, chunk.receivedAtMs - seconds * 1000);
  });
  let closed = false;
  let failed = false;
  return {
    enabled,
    write(id, chunk) {
      if (closed || failed) return;
      const pcm = Buffer.from(chunk.pcm, 'base64');
      if (!pcm.length || pcm.length % 2 !== 0) return;
      try {
        append.immediate(id, chunk, pcm);
      } catch {
        failed = true;
        console.warn(
          'Hearing capture stopped because the local capture store could not be written.',
        );
      }
    },
    close() {
      if (closed) return;
      closed = true;
      db.close();
      dispose();
    },
  };
}

export function exportHearingCapture(
  home: string,
  id: string,
  directory: string,
  report: unknown,
): void {
  const path = capturePath(home);
  if (!existsSync(path)) throw new Error('No hearing-test capture is active');
  const db = open(path, false);
  try {
    db.transaction(() => {
      const rows = db.query('SELECT metadata, pcm FROM chunks WHERE session=? ORDER BY id');
      const count = db.query('SELECT 1 FROM chunks WHERE session=? LIMIT 1').get(id);
      if (!count) throw new Error('No hearing-test audio for this session');
      exportHearingFiles(
        directory,
        report,
        rows.iterate(id) as Iterable<{ metadata: string; pcm: Uint8Array }>,
      );
      db.query('INSERT INTO exported VALUES(?)').run(id);
      db.query('DELETE FROM chunks WHERE session=?').run(id);
    }).immediate();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
}
