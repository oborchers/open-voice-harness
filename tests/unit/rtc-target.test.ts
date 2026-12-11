import { expect, test } from 'bun:test';
import { requestJitterTarget } from '../../apps/web/platform/rtc-target';
import { RtcMetrics } from '../../apps/web/platform/rtc-metrics';

test('receiver target defaults to 100 ms and remains distinct from measured delay', () => {
  const receiver = { jitterBufferTarget: null } as RTCRtpReceiver;
  expect(requestJitterTarget(receiver)).toBe(100);
  expect(requestJitterTarget(receiver, 60)).toBe(60);
  const metrics = new RtcMetrics(0);
  metrics.receiverTarget(requestJitterTarget(receiver));
  const sample = metrics.sample(new Map(), 1000);
  expect(sample?.jitterBufferRequestedMs).toBe(100);
  expect(sample?.jitterBufferMs).toBeUndefined();
  expect(sample?.jitterBufferTargetMs).toBeUndefined();
});
test('unsupported, rejected and browser-default targets stay unknown without breaking playback', () => {
  expect(requestJitterTarget(undefined)).toBeUndefined();
  expect(requestJitterTarget({} as RTCRtpReceiver)).toBeUndefined();
  const receiver = { jitterBufferTarget: null } as RTCRtpReceiver;
  expect(requestJitterTarget(receiver, null)).toBeUndefined();
  expect(receiver.jitterBufferTarget).toBeNull();
  const rejected = Object.defineProperty({}, 'jitterBufferTarget', {
    set() {
      throw new Error('unsupported');
    },
  }) as RTCRtpReceiver;
  expect(requestJitterTarget(rejected)).toBeUndefined();
  const ignored = Object.defineProperty({}, 'jitterBufferTarget', {
    set() {},
    get() {
      return null;
    },
  }) as RTCRtpReceiver;
  expect(requestJitterTarget(ignored)).toBeUndefined();
  const metrics = new RtcMetrics(0);
  metrics.receiverTarget(undefined);
  expect(metrics.sample(new Map(), 0)?.jitterBufferRequestedMs).toBeUndefined();
});
