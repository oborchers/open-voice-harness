import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { report, formatReport } from '@ovh/server';
import { main } from '../../apps/cli';
import { spyOn } from 'bun:test';
import faulty from '../fixtures/report/faulty.json';
import healthy from '../fixtures/report/healthy.json';

const cli = resolve('apps/cli/index.ts');
test('report command selects latest folder session or explicit ID, works offline and never mutates the database', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-report-')));
  try {
    const home = join(root, 'home'),
      cwd = join(root, 'project');
    mkdirSync(home);
    mkdirSync(cwd);
    mkdirSync(join(home, 'state'));
    const path = join(home, 'state/runtime.sqlite');
    const db = new Database(path);
    // Deliberately minimal old schema: Store construction or migration would change it.
    db.exec(
      'CREATE TABLE sessions(id TEXT, folder TEXT); CREATE TABLE events(seq INTEGER, session_id TEXT, value TEXT);',
    );
    for (const [id, events] of [
      ['old', faulty],
      ['latest', healthy],
    ] as const) {
      db.query('INSERT INTO sessions VALUES(?,?)').run(id, cwd);
      for (const e of events)
        db.query('INSERT INTO events VALUES(?,?,?)').run(e.seq, id, JSON.stringify(e));
    }
    const linked = {
      ...healthy[healthy.length - 1]!,
      seq: 100000,
      type: 'live.steerResult',
      data: {
        interruptionId: 'stop_1_1_3',
        responseId: null,
        eventId: 'steer_1',
        instruction: 'Stop.',
        bytes: 5,
        transportResult: 'rejected',
        providerAcceptance: 'unknown',
      },
    };
    db.query('INSERT INTO events VALUES(?,?,?)').run(linked.seq, 'latest', JSON.stringify(linked));
    db.close();
    const before = readFileSync(path);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      void main(['report', 'latest', '--home', home, '--json']);
      void main(['report', 'old', '--home', home]);
      expect(process.exitCode).toBe(1);
    } finally {
      output.mockRestore();
      process.exitCode = 0;
    }
    expect(() => main(['report', '--home', home])).toThrow('Session not found');
    expect(report({ home, cwd }).status).toBe('PASS');
    expect(report({ home, cwd }, 'old').status).toBe('FAIL');
    expect(() => report({ home, cwd }, 'missing')).toThrow('Session not found');
    expect(() => report({ home, cwd: home })).toThrow('Session not found');
    for (const [id, code, status] of [
      ['old', 1, 'FAIL'],
      ['latest', 0, 'PASS'],
    ] as const) {
      const run = Bun.spawnSync([process.execPath, cli, 'report', id, '--home', home, '--json'], {
        cwd,
      });
      expect(run.exitCode).toBe(code);
      expect((JSON.parse(run.stdout.toString()) as { status: string }).status).toBe(status);
    }
    const plain = Bun.spawnSync([process.execPath, cli, 'report', '--home', home], { cwd });
    expect(plain.exitCode).toBe(0);
    expect(plain.stdout.toString()).toContain('Timeline:');
    for (const field of ['stop_1_1_3', 'steer_1', 'rejected', 'providerAcceptance'])
      expect(plain.stdout.toString()).toContain(field);
    const linkedJson = Bun.spawnSync(
      [process.execPath, cli, 'report', 'latest', '--home', home, '--json'],
      { cwd },
    );
    expect(linkedJson.exitCode).toBe(0);
    expect(
      (JSON.parse(linkedJson.stdout.toString()) as ReturnType<typeof report>).timeline.at(-1)
        ?.observations,
    ).toMatchObject({
      interruptionId: 'stop_1_1_3',
      responseId: null,
      eventId: 'steer_1',
      transportResult: 'rejected',
      providerAcceptance: 'unknown',
    });
    expect(formatReport(report({ home, cwd }, 'old'))).toContain('FAIL unsolicited_output');
    expect(readFileSync(path).equals(before)).toBe(true);
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile]\nmodel="gpt-live-1.1"\n[profile.live]\nadapter="gpt-live"\n',
    );
    const priced = report({ home, cwd });
    expect(priced.costs.liveEstimatedUsd).toBeCloseTo(0.0475);
    expect(priced.costs.rateAssumptions).toHaveLength(3);
    const asOf = '2026-12-12T00:00:00.000Z';
    expect(report({ home, cwd }, 'latest', asOf).tail.asOf).toBe(asOf);
    const dated = Bun.spawnSync(
      [process.execPath, cli, 'report', 'latest', '--home', home, '--as-of', asOf, '--json'],
      { cwd },
    );
    expect(dated.exitCode).toBe(0);
    expect((JSON.parse(dated.stdout.toString()) as { tail: { asOf: string } }).tail.asOf).toBe(
      asOf,
    );
    const outputDated = spyOn(console, 'log').mockImplementation(() => {});
    try {
      void main(['report', 'latest', '--home', home, '--as-of', asOf]);
    } finally {
      outputDated.mockRestore();
    }
    expect(() => main(['report', '--as-of'])).toThrow('Missing value for --as-of');
    expect(() => report({ home, cwd }, 'latest', 'invalid')).toThrow('Invalid report time');
    const missing = Bun.spawnSync(
      [process.execPath, cli, 'report', '--home', join(root, 'absent')],
      { cwd },
    );
    expect(missing.exitCode).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
