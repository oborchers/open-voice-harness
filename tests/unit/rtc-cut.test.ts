import { expect, test } from 'bun:test';
import { RtcCut } from '../../apps/web/platform/rtc-cut';
import { RtcMetrics } from '../../apps/web/platform/rtc-metrics';
import { settleRtc } from './rtc-fixture';
import { virtualTime } from './time';

function fixture(delayEstimate: () => Promise<number | undefined>) {
  const time = virtualTime();
  const muted: boolean[] = [];
  const began = Date.parse(time.clock.now());
  const cut = new RtcCut({
    scheduler: time.scheduler,
    now: () => Date.parse(time.clock.now()) - began,
    mute: (value) => muted.push(value),
    delayEstimate,
  });
  return { time, cut, muted };
}

test('the sound returns when the rest of the interrupted answer has left the buffer', async () => {
  const f = fixture(() => Promise.resolve(900));
  f.cut.interrupted();
  f.time.advance(100);
  f.cut.resumed();
  await settleRtc();
  f.time.advance(799);
  expect(f.muted).toEqual([true]);
  f.time.advance(1);
  expect(f.muted).toEqual([true, false]);
  expect(f.time.pending).toBe(0);
});

test('a next answer that comes after the rest is heard at once', async () => {
  const f = fixture(() => Promise.resolve(900));
  f.cut.interrupted();
  f.time.advance(1000);
  f.cut.resumed();
  await settleRtc();
  expect(f.muted).toEqual([true, false]);
});

test('without a measurement the sound returns at once, as without an interruption', async () => {
  for (const measured of [
    () => Promise.resolve(undefined),
    () => Promise.reject(new Error('closed')),
  ]) {
    const f = fixture(measured);
    f.cut.resumed();
    expect(f.muted).toEqual([false]);
    f.cut.interrupted();
    f.cut.resumed();
    await settleRtc();
    expect(f.muted).toEqual([false, true, false]);
  }
});

test('a second interruption and a closed peer drop the pending return', async () => {
  const f = fixture(() => Promise.resolve(900));
  f.cut.interrupted();
  f.cut.resumed();
  await settleRtc();
  f.cut.interrupted();
  f.time.advance(2000);
  expect(f.muted).toEqual([true, true]);
  f.cut.resumed();
  f.cut.close();
  await settleRtc();
  expect(f.muted).toEqual([true, true]);
  expect(f.time.pending).toBe(0);
});

test('the sound follows the estimate also when the real rest is shorter or longer', async () => {
  // The answer is announced 500 ms after the interruption, whatever still waits in the buffer.
  for (const [estimate, silent] of [
    [200, 500],
    [500, 500],
    [1500, 1500],
    [0, 500],
    [-100, 500],
    [Number.NaN, 500],
  ] as const) {
    const f = fixture(() => Promise.resolve(estimate));
    f.cut.interrupted();
    f.time.advance(500);
    f.cut.resumed();
    await settleRtc();
    f.time.advance(silent - 500);
    expect(f.muted).toEqual([true, false]);
  }
});

test('the estimate is the mean delay of the sound given out since the last sample', () => {
  const report = (delay: number, emitted: number) =>
    new Map([
      ['video', { id: 'video', type: 'inbound-rtp', kind: 'video' }],
      [
        'in',
        {
          id: 'in',
          type: 'inbound-rtp',
          kind: 'audio',
          jitterBufferDelay: delay,
          jitterBufferEmittedCount: emitted,
        },
      ],
    ]) as unknown as RTCStatsReport;
  const metrics = new RtcMetrics(0);
  expect(metrics.delayEstimate(report(1, 48_000))).toBeUndefined();
  metrics.sample(report(1, 48_000), 0);
  expect(metrics.delayEstimate(report(1 + 0.9 * 24_000, 72_000))).toBe(900);
  expect(metrics.delayEstimate(report(1, 48_000))).toBeUndefined();
  expect(metrics.delayEstimate(report(1 + 10 * 24_000, 72_000))).toBe(3000);
  expect(metrics.delayEstimate(new Map() as unknown as RTCStatsReport)).toBeUndefined();
  // A report without the delay, and counters that started again, say nothing.
  const bare = report(1, 72_000);
  delete (bare.get('in') as { jitterBufferDelay?: number }).jitterBufferDelay;
  expect(metrics.delayEstimate(bare)).toBeUndefined();
  expect(metrics.delayEstimate(report(0.5, 72_000))).toBeUndefined();
});
