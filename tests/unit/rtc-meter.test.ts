import { expect, test } from 'bun:test';
import { rtcMeter } from '../../apps/web/platform/rtc-meter';

test('RTC analyser uses existing context upstream of a permanently silent branch and disconnects every node', () => {
  const connections: object[] = [];
  const closed: string[] = [];
  let level = 0.25;
  const destination = {};
  const silent = {
    gain: { value: 1 },
    connect(to: object) {
      connections.push(to);
      return to;
    },
    disconnect() {
      closed.push('gain');
    },
  };
  const analyser = {
    fftSize: 0,
    getFloatTimeDomainData(samples: Float32Array) {
      samples.fill(level);
    },
    connect(to: object) {
      connections.push(to);
      return silent;
    },
    disconnect() {
      closed.push('analyser');
    },
  };
  const source = {
    connect(to: object) {
      connections.push(to);
      return analyser;
    },
    disconnect() {
      closed.push('source');
    },
  };
  const stream = {} as MediaStream;
  const context = {
    destination,
    createMediaStreamSource(value: MediaStream) {
      expect(value).toBe(stream);
      return source;
    },
    createAnalyser: () => analyser,
    createGain: () => silent,
  } as unknown as AudioContext;
  const meter = rtcMeter(context, stream);
  expect(connections).toEqual([analyser, silent, destination]);
  expect(silent.gain.value).toBe(0);
  expect(analyser.fftSize).toBe(2048);
  expect(meter.rms()).toBe(0.25);
  level = 0;
  expect(meter.rms()).toBe(0);
  level = 0.5;
  expect(meter.rms()).toBe(0.5);
  meter.close();
  expect(closed).toEqual(['source', 'analyser', 'gain']);
});
