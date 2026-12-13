import assert from 'node:assert/strict';
import { main } from '../../apps/cli';
import { start } from '@ovh/server';
import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HearingChunk, SessionId } from '@ovh/core/contracts';
import {
  exportHearingCapture,
  startHearingCapture,
} from '../../packages/server/src/platform/hearing-capture';

const id = 'ses_00000000000000000000000001' as SessionId;
const other = 'ses_00000000000000000000000002' as SessionId;
const sample: HearingChunk = {
  source: 'relay',
  receivedAtMs: 2000,
  rate: 24000,
  providerGen: 1,
  clientGen: 1,
  playbackEpoch: 0,
  pcm: 'AIA=',
  turnId: 2,
  responseId: 'response_2',
  sourceSegment: 8,
  sourcePosition: 2400,
};

for (const seconds of [1, 0]) {
  test(`hearing export uses a ${seconds}-second rolling window, 0 keeps all audio`, () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-hearing-'));
    const recording = startHearingCapture(home, seconds);
    const path = join(home, 'export');
    try {
      expect(recording.enabled(id)).toBe(true);
      recording.write(id, { ...sample, receivedAtMs: 0, pcm: 'AAA=' });
      recording.write(id, sample);
      const { turnId, responseId, ...unattributed } = sample;
      expect([turnId, responseId]).toEqual([2, 'response_2']);
      recording.write(id, {
        ...unattributed,
        source: 'worklet',
        receivedAtMs: 2006,
        frame: 2400,
        sourcePosition: 2401,
        pcm: '/38=',
      });
      recording.write(other, { ...sample, source: 'webrtc-track' });
      const report = { sessionId: id };
      const occupied = join(home, 'exists');
      mkdirSync(occupied);
      expect(() => exportHearingCapture(home, id, occupied, report)).toThrow('EEXIST');
      exportHearingCapture(home, id, path, report);
      expect(recording.enabled(id)).toBe(false);
      expect(recording.enabled(other)).toBe(true);
      recording.write(id, sample);
      expect(() => exportHearingCapture(home, id, occupied, report)).toThrow(
        'No hearing-test audio',
      );
      expect(JSON.parse(readFileSync(join(path, 'report.json'), 'utf8'))).toEqual(report);
      expect(readFileSync(join(path, 'relay-24000.s16le'))).toEqual(
        Buffer.from(seconds === 0 ? [0, 0, 0, 128] : [0, 128]),
      );
      expect(readFileSync(join(path, 'worklet-24000.s16le'))).toEqual(Buffer.from([255, 127]));
      const metadata = readFileSync(join(path, 'audio.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row) as HearingChunk);
      expect(metadata.at(-1)).toMatchObject({
        source: 'worklet',
        turnId: 2,
        responseId: 'response_2',
        frame: 2400,
        receivedAtMs: 2006,
      });
      expect(statSync(join(path, 'worklet-24000.s16le')).mode & 0o777).toBe(0o600);
      recording.close();
      recording.close();
      expect(existsSync(join(home, 'hearing-capture', 'capture.sqlite'))).toBe(false);
      expect(existsSync(path)).toBe(true);
      expect(() => exportHearingCapture(home, other, occupied, report)).toThrow(
        'No hearing-test capture',
      );
    } finally {
      recording.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test('hearing capture requires an explicit flag, a nonnegative duration, and a private listener', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ovh-hearing-policy-'));
  try {
    await assert.rejects(
      async () => await main(['--home', home, '--hearing-window', '1']),
      /--hearing-window requires --hearing-capture/,
    );
    await assert.rejects(
      async () => await main(['--home', home, '--hearing-capture', '--hearing-window', '-1']),
      /Hearing capture duration must be a nonnegative integer/,
    );
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[server]\npublic_url="http://127.0.0.1:7878"\n',
    );
    expect(() => start({ home, cwd: home, hearingCaptureSeconds: 120 })).toThrow(
      'Hearing capture requires a loopback listener without a public URL',
    );
    expect(existsSync(join(home, 'hearing-capture'))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

for (const enabled of [false, true]) {
  test(`server startup discards a previous capture left open at process exit (capture enabled: ${enabled})`, () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-hearing-restart-'));
    const path = join(home, 'hearing-capture', 'capture.sqlite');
    const config = { home, cwd: home, port: 0 };
    try {
      const child = Bun.spawnSync([
        process.execPath,
        '-e',
        `import { startHearingCapture } from './packages/server/src/platform/hearing-capture';
         const capture = startHearingCapture(Bun.argv[1], 0);
         capture.write(${JSON.stringify(id)}, ${JSON.stringify(sample)});
         process.exit(0);`,
        home,
      ]);
      expect(child.exitCode).toBe(0);
      expect(existsSync(path)).toBe(true);
      const runtime = start(enabled ? { ...config, hearingCaptureSeconds: 0 } : config);
      try {
        expect(existsSync(path)).toBe(enabled);
        expect(() =>
          exportHearingCapture(home, id, join(home, 'export'), { sessionId: id }),
        ).toThrow(enabled ? 'No hearing-test audio' : 'No hearing-test capture');
        for (const suffix of enabled ? ['-journal'] : ['-wal', '-shm', '-journal'])
          expect(existsSync(path + suffix)).toBe(false);
      } finally {
        runtime.close();
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
}
