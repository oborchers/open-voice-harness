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
      return to;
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
  const playbackGain = meter.playback?.();
  expect(playbackGain?.value).toBe(0);
  expect(meter.playback?.()).toBe(playbackGain);
  expect(connections).toHaveLength(5);
  expect(connections.slice(-2)).toEqual([silent, destination]);
  meter.close();
  expect(closed).toEqual(['source', 'analyser', 'gain', 'gain']);
});

test('the optional RTC tap receives track PCM and can fail without changing the meter', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
  const trace: string[] = [];
  const port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    close: () => trace.push('port closed'),
  };
  const chain = { connect: () => chain, disconnect: () => {} };
  const source = { connect: (node: object) => node, disconnect: () => {} };
  const context = {
    destination: {},
    createMediaStreamSource: () => source,
    createAnalyser: () => chain,
    createGain: () => ({ ...chain, gain: { value: 1 } }),
  } as unknown as AudioContext;
  let supported = true;
  Object.defineProperty(globalThis, 'AudioWorkletNode', {
    configurable: true,
    value: class {
      constructor(_context: AudioContext, name: string) {
        expect(name).toBe('ovh-hearing-rtc');
        if (!supported) throw new Error('Unsupported worklet');
      }
      readonly port = port;
      connect() {
        trace.push('tap connected');
      }
      disconnect() {
        trace.push('tap disconnected');
      }
    },
  });
  const capture = () => trace.push('got PCM');
  try {
    const meter = rtcMeter(context, {} as MediaStream, capture);
    port.onmessage?.(new MessageEvent('message'));
    meter.close();
    expect(trace).toEqual(['tap connected', 'got PCM', 'tap disconnected', 'port closed']);
    expect(port.onmessage).toBeNull();
    supported = false;
    rtcMeter(context, {} as MediaStream, capture).close();
    expect(trace).toHaveLength(4);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'AudioWorkletNode', saved);
    else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
  }
});
