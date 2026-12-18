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

test('samples that pass the jitter buffer while the sound is off are received but not rendered', () => {
  const out = new RtcOutput(0);
  out.sample(row(100), 10, false);
  expect(out.rendered).toBe(100);
  out.silenced = true;
  out.sample(row(300), 20, false);
  expect(out.received).toBe(300);
  expect(out.rendered).toBe(100);
  out.silenced = false;
  out.sample(row(400), 30, false);
  expect(out.rendered).toBe(200);
});
