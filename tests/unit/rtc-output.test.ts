import { expect, test } from 'bun:test';
import { RtcOutput } from '../../apps/web/platform/rtc-output';

const row = (emitted: number) =>
  ({
    id: 'in',
    type: 'inbound-rtp',
    kind: 'audio',
    jitterBufferEmittedCount: emitted,
    totalSamplesReceived: emitted,
  }) as unknown as RTCInboundRtpStreamStats;

test('samples that pass the jitter buffer while the sound is off are received but not counted as unblocked', () => {
  const out = new RtcOutput(0);
  out.sample(row(100), 10, false);
  expect(out.unblocked).toBe(100);
  out.silence(true);
  out.sample(row(300), 20, false);
  expect(out.received).toBe(300);
  // The interval in which the key changed mixes heard and silent samples, so it counts for nothing.
  expect(out.unblocked).toBe(100);
  out.sample(row(350), 25, false);
  expect(out.unblocked).toBe(100);
  out.silence(false);
  out.sample(row(400), 30, false);
  expect(out.unblocked).toBe(100);
  out.sample(row(500), 40, false);
  expect(out.unblocked).toBe(200);
});

test('turning the sound off and on between two samples leaves that interval unrendered', () => {
  const out = new RtcOutput(0);
  out.sample(row(100), 10, false);
  out.silence(true);
  out.silence(false);
  out.sample(row(300), 20, false);
  expect(out.unblocked).toBe(100);
  out.sample(row(400), 30, false);
  expect(out.unblocked).toBe(200);
});
