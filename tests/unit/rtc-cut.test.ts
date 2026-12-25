import { expect, test } from 'bun:test';
import { RtcCut } from '../../apps/web/platform/rtc-cut';
import { RtcMetrics } from '../../apps/web/platform/rtc-metrics';
import { settleRtc } from './rtc-fixture';
import { virtualTime } from './time';

function fixture(buffered: () => Promise<number | undefined>) {
  const time = virtualTime();
  const muted: boolean[] = [];
  const began = Date.parse(time.clock.now());
  const cut = new RtcCut({
    scheduler: time.scheduler,
    now: () => Date.parse(time.clock.now()) - began,
    mute: (value) => muted.push(value),
    buffered,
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

test('the buffer length comes from the receive delay since the last sample', () => {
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
  expect(metrics.buffered(report(1, 48_000))).toBeUndefined();
  metrics.sample(report(1, 48_000), 0);
  expect(metrics.buffered(report(1 + 0.9 * 24_000, 72_000))).toBe(900);
  expect(metrics.buffered(report(1, 48_000))).toBeUndefined();
  expect(metrics.buffered(report(1 + 10 * 24_000, 72_000))).toBe(3000);
  expect(metrics.buffered(new Map() as unknown as RTCStatsReport)).toBeUndefined();
});
