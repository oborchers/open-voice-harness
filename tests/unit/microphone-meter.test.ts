import { expect, test } from 'bun:test';
import { microphoneMeter } from '../../apps/web/platform/microphone-meter';

function fixture(settings: MediaTrackSettings = { deviceId: 'actual-input' }) {
  let stopped = 0;
  let closed = 0;
  const capture = Promise.withResolvers<MediaStream>();
  const track = { stop: () => stopped++, getSettings: () => settings };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  const node = { connect: () => {} };
  const context = {
    createMediaStreamSource: () => node,
    createAnalyser: () => ({
      fftSize: 4,
      getFloatTimeDomainData: (data: Float32Array) => data.set([0, -0.5, 0.25, 0]),
    }),
    resume: () => Promise.resolve(),
    close: () => {
      closed++;
      return Promise.resolve();
    },
  } as unknown as AudioContext;
  return {
    meter: (signal: AbortSignal) =>
      microphoneMeter(signal, { context: () => context, microphone: () => capture.promise }),
    stream,
    capture,
    stopped: () => stopped,
    closed: () => closed,
  };
}

test('the setup microphone meter reads the audio peak and releases hardware on stop', async () => {
  const f = fixture();
  const controller = new AbortController();
  const pending = f.meter(controller.signal);
  f.capture.resolve(f.stream);
  const meter = await pending;
  expect(meter.level()).toBe(0.5);
  expect(meter.deviceId).toBe('actual-input');
  controller.abort();
  expect(f.stopped()).toBe(1);
  expect(f.closed()).toBe(1);
});

test('the setup microphone releases streams arriving after cancellation', async () => {
  const f = fixture();
  const controller = new AbortController();
  const pending = f.meter(controller.signal);
  controller.abort();
  f.capture.resolve(f.stream);
  const failure: unknown = await pending.catch((error: unknown) => error);
  expect(failure).toMatchObject({ name: 'AbortError' });
  expect(f.stopped()).toBe(1);
  expect(f.closed()).toBe(1);
});

test('the meter remains usable if the browser withholds the capture device ID', async () => {
  const f = fixture({});
  const controller = new AbortController();
  const pending = f.meter(controller.signal);
  f.capture.resolve(f.stream);
  const meter = await pending;
  expect(meter.level()).toBe(0.5);
  expect(meter.deviceId).toBeUndefined();
  controller.abort();
});
