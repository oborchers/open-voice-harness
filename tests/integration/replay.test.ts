import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import input from '../fixtures/replay/capture-input.json';
import { parseReplay } from '../replay/format';

test('replay CLI records a copied SQLite range without modifying it and replays offline', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ovh-replay-'));
  try {
    const path = join(dir, 'copy.sqlite');
    const db = new Database(path);
    db.exec('CREATE TABLE events(seq INTEGER, session_id TEXT, value TEXT)');
    db.query('INSERT INTO events VALUES(?,?,?)').run(
      input.seq,
      input.sessionId,
      JSON.stringify(input),
    );
    db.close();
    const before = readFileSync(path);
    const destination = join(dir, 'recording.json');
    const record = Bun.spawnSync([
      'bun',
      'run',
      'replay',
      'capture',
      'interruption',
      path,
      '1',
      '1',
      destination,
    ]);
    expect(new TextDecoder().decode(record.stderr)).not.toContain('error:');
    expect(record.exitCode).toBe(0);
    expect(readFileSync(path)).toEqual(before);
    const r = parseReplay(JSON.parse(readFileSync(destination, 'utf8')));
    expect(r.events[0]!.data['text']).toBe('[redacted]');
    const repeat = Bun.spawnSync([
      'bun',
      'run',
      'replay',
      'capture',
      'interruption',
      path,
      '1',
      '1',
      destination,
    ]);
    expect(repeat.exitCode).not.toBe(0);
    const replay = Bun.spawnSync([
      'bun',
      'run',
      'replay',
      'run',
      'tests/fixtures/replay/restart.json',
    ]);
    expect(new TextDecoder().decode(replay.stderr)).toContain('1 pass');
    expect(replay.exitCode).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
