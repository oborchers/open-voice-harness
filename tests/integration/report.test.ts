import { digest } from '../../packages/server/src/platform/runtime';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '@ovh/core';
import { report, formatReport } from '@ovh/server';
import { main } from '../../apps/cli';
import { openDatabase } from '../../packages/server/src/platform/database';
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
    const db = openDatabase(path);
    let nextId = 0;
    const store = new Store(
      db,
      { now: () => faulty[0]!.time },
      { next: () => `ses_${String(++nextId).padStart(26, '0')}` },
      { digest },
    );
    const first = store.create(cwd).id;
    const latest = store.create(cwd).id;
    const otherFolder = store.create(home).id;
    const insertEvent = db.query('INSERT INTO events(session_id,time,value) VALUES(?,?,?)');
    for (const [id, events] of [
      [first, faulty],
      [latest, healthy],
      [otherFolder, healthy],
    ] as const) {
      for (const event of events)
        insertEvent.run(id, event.time, JSON.stringify({ ...event, sessionId: id }));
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
    insertEvent.run(latest, linked.time, JSON.stringify({ ...linked, sessionId: latest }));
    store.close();
    const before = readFileSync(path);
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      void main(['report', latest, '--home', home, '--json']);
      void main(['report', first, '--home', home]);
      expect(process.exitCode).toBe(1);
    } finally {
      output.mockRestore();
      process.exitCode = 0;
    }
    expect(report({ home, cwd: root }).sessionId).toBe(otherFolder);
    expect(report({ home, cwd })).toMatchObject({ status: 'PASS', sessionId: latest });
    expect(report({ home, cwd }, first).status).toBe('FAIL');
    expect(() => report({ home, cwd }, 'missing')).toThrow('Session not found');
    for (const [id, code, status] of [
      [first, 1, 'FAIL'],
      [latest, 0, 'PASS'],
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
    const outside = Bun.spawnSync([process.execPath, cli, 'report', '--home', home, '--json'], {
      cwd: root,
    });
    expect(outside.exitCode).toBe(0);
    expect(JSON.parse(outside.stdout.toString())).toMatchObject({ sessionId: otherFolder });
    for (const field of ['stop_1_1_3', 'steer_1', 'rejected', 'providerAcceptance'])
      expect(plain.stdout.toString()).toContain(field);
    const linkedJson = Bun.spawnSync(
      [process.execPath, cli, 'report', latest, '--home', home, '--json'],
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
    expect(formatReport(report({ home, cwd }, first))).toContain('FAIL unsolicited_output');
    expect(readFileSync(path).equals(before)).toBe(true);
    for (const model of ['gpt-live-1.1', 'gpt-live-1.2']) {
      writeFileSync(
        join(home, 'config.toml'),
        `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="${model}"
`,
      );
      const priced = report({ home, cwd });
      expect(priced.costs.liveEstimatedUsd).toBeCloseTo(0.0475);
      expect(priced.costs.rateAssumptions).toHaveLength(3);
    }
    const asOf = '2026-12-12T00:00:00.000Z';
    expect(report({ home, cwd }, latest, asOf).tail.asOf).toBe(asOf);
    const dated = Bun.spawnSync(
      [process.execPath, cli, 'report', latest, '--home', home, '--as-of', asOf, '--json'],
      { cwd },
    );
    expect(dated.exitCode).toBe(0);
    expect((JSON.parse(dated.stdout.toString()) as { tail: { asOf: string } }).tail.asOf).toBe(
      asOf,
    );
    const outputDated = spyOn(console, 'log').mockImplementation(() => {});
    try {
      void main(['report', latest, '--home', home, '--as-of', asOf]);
    } finally {
      outputDated.mockRestore();
    }
    expect(() => main(['report', '--as-of'])).toThrow('Missing value for --as-of');
    expect(() => report({ home, cwd }, latest, 'invalid')).toThrow('Invalid report time');
    const missing = Bun.spawnSync(
      [process.execPath, cli, 'report', '--home', join(root, 'absent')],
      { cwd },
    );
    expect(missing.exitCode).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);
