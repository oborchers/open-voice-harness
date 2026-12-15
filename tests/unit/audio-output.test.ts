import { expect, test } from 'bun:test';
import {
  audioOutputs,
  canRouteAudio,
  localOutputTest,
  routeAudio,
} from '../../apps/web/platform/audio-output';

function sink(fail: string[] = [], start = '') {
  let sinkId = start;
  const calls: string[] = [];
  return {
    calls,
    get sinkId() {
      return sinkId;
    },
    setSinkId(id: string) {
      calls.push(id);
      if (fail.includes(id)) return Promise.reject(new Error('Unavailable sink'));
      sinkId = id;
      return Promise.resolve();
    },
  };
}

test('sink support, selection and fallback are shared by both playback paths', async () => {
  const routed = sink();
  expect(await routeAudio(routed as unknown as HTMLAudioElement, 'headset')).toBe('headset');
  expect(routed.calls).toEqual(['headset']);
  const missing = sink(['headset'], 'speakers');
  expect(await routeAudio(missing as unknown as AudioContext, 'headset')).toBe('');
  expect(missing.calls).toEqual(['headset', '']);
  const denied = sink(['', 'headset'], 'speakers');
  expect(await routeAudio(denied as unknown as AudioContext, 'headset')).toBe('speakers');
  expect(await routeAudio(denied as unknown as AudioContext, '')).toBe('speakers');
  expect(await routeAudio({ sinkId: { type: 'none' } } as unknown as AudioContext, 'headset')).toBe(
    '',
  );
  expect(await routeAudio({} as HTMLAudioElement, 'headset')).toBe('');
});

test('the device picker lists explicit outputs only and checks both sink APIs', async () => {
  const entries: MediaDeviceInfo[] = [
    { kind: 'audioinput', deviceId: 'mic' },
    { kind: 'audiooutput', deviceId: '' },
    { kind: 'audiooutput', deviceId: 'default' },
    { kind: 'audiooutput', deviceId: 'headset' },
  ].map((entry) => ({
    ...entry,
    kind: entry.kind as MediaDeviceKind,
    label: '',
    groupId: '',
    toJSON: () => ({}),
  }));
  const output = audioOutputs({
    mediaDevices: { enumerateDevices: () => Promise.resolve(entries) },
  } as unknown as Navigator);
  expect(await output.list()).toEqual([entries[3]!]);
  const context = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const element = Object.getOwnPropertyDescriptor(globalThis, 'HTMLMediaElement');
  const set = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { configurable: true, value });
  try {
    expect(canRouteAudio()).toBe(false);
    class WithSink {
      setSinkId() {}
    }
    class WithoutSink {}
    set('HTMLMediaElement', undefined);
    set('AudioContext', WithSink);
    expect(canRouteAudio()).toBe(false);
    set('HTMLMediaElement', WithSink);
    expect(canRouteAudio()).toBe(true);
    set('AudioContext', WithoutSink);
    expect(canRouteAudio()).toBe(false);
    set('AudioContext', WithSink);
    set('HTMLMediaElement', WithoutSink);
    expect(canRouteAudio()).toBe(false);
  } finally {
    if (context) Object.defineProperty(globalThis, 'AudioContext', context);
    else Reflect.deleteProperty(globalThis, 'AudioContext');
    if (element) Object.defineProperty(globalThis, 'HTMLMediaElement', element);
    else Reflect.deleteProperty(globalThis, 'HTMLMediaElement');
  }
});

function toneContext() {
  let closed = 0;
  let started = 0;
  const routed = sink();
  const ready = Promise.withResolvers<void>();
  const tone = {
    connect: () => gain,
    frequency: { value: 0 },
    onended: null as (() => void) | null,
    start() {
      started++;
      ready.resolve();
    },
    stop() {},
  };
  const gain = {
    connect() {},
    gain: { setValueAtTime() {}, linearRampToValueAtTime() {} },
  };
  const context = {
    ...routed,
    currentTime: 0,
    resume: () => Promise.resolve(),
    close() {
      closed++;
      return Promise.resolve();
    },
    createOscillator: () => tone,
    createGain: () => gain,
  };
  return {
    context: context as unknown as AudioContext,
    ready: ready.promise,
    tone,
    counts: () => ({ closed, started }),
  };
}

test.each(['finish', 'stop'] as const)('the test tone releases its context on %s', async (end) => {
  const { context, tone, ready, counts } = toneContext();
  const control = new AbortController();
  const routes: string[] = [];
  const playing = localOutputTest(context, 'headset', control.signal, (id) => routes.push(id));
  await ready;
  expect(routes).toEqual(['headset']);
  if (end === 'stop') control.abort();
  else tone.onended?.();
  await playing;
  expect(counts()).toEqual({ closed: 1, started: 1 });
  expect(tone.onended).toBeNull();
});

test('an aborted or failed output startup leaves no test context', async () => {
  const first = toneContext();
  const control = new AbortController();
  const playing = localOutputTest(first.context, '', control.signal, () => {});
  control.abort();
  expect(await playing.catch((error: unknown) => error)).toMatchObject({ name: 'AbortError' });
  expect(first.counts()).toEqual({ closed: 1, started: 0 });
  const second = toneContext();
  second.context.resume = () => Promise.reject(new Error('Playback refused'));
  const rejected = localOutputTest(second.context, '', new AbortController().signal, () => {});
  expect(await rejected.catch((error: unknown) => error)).toMatchObject({
    message: 'Playback refused',
  });
  expect(second.counts()).toEqual({ closed: 1, started: 0 });
});
