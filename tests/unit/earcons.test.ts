import { expect, test } from 'bun:test';
import { Earcons } from '../../apps/web/platform/earcons';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  let stops = 0;
  const ramps: number[][] = [];
  const stopTimes: (number | undefined)[] = [];
  let disconnected = 0;
  let stopFails = false;
  const sources: { onended: (() => void) | null; loop: boolean }[] = [];
  const context = {
    state: 'running',
    currentTime: 1,
    createGain: () => ({
      connect() {},
      disconnect() {},
      gain: {
        value: 1,
        setValueAtTime() {},
        linearRampToValueAtTime(value: number, at: number) {
          ramps.push([value, at]);
        },
      },
    }),
    destination: {},
    decodeAudioData: () => Promise.resolve({ duration: 2.2 } as AudioBuffer),
    createBufferSource() {
      const source = {
        buffer: null as AudioBuffer | null,
        loop: false,
        onended: null as (() => void) | null,
        connect() {},
        start() {},
        stop(at?: number) {
          stops++;
          stopTimes.push(at);
          if (source.loop) time.scheduler.after(25, () => source.onended?.());
          if (stopFails) throw new Error('Interrupted source already stopped');
        },
        disconnect() {
          disconnected++;
        },
      };
      sources.push(source);
      return source;
    },
  };
  const earcons = new Earcons(
    context as unknown as AudioContext,
    () => Promise.resolve(new ArrayBuffer(1)),
    time.scheduler,
  );
  return {
    earcons,
    time,
    ramps,
    stopTimes,
    sources,
    context,
    failStop() {
      stopFails = true;
    },
    get counts() {
      return { stops, disconnected };
    },
  };
}

test('natural earcon completion cancels the safety timer and cleans up exactly once', async () => {
  const f = fixture();
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  const playing = f.earcons.play('ended');
  expect(f.time.pending).toBe(1);
  const ended = f.sources[0]!.onended!;
  ended();
  ended();
  await playing;
  f.time.advance(2700);
  expect(f.time.pending).toBe(0);
  expect(f.counts).toEqual({ stops: 0, disconnected: 1 });
});

test('all earcons resolve and stop after duration plus 500 ms when a suspended context never emits ended', async () => {
  const f = fixture();
  const names = ['ready', 'ended', 'lost', 'restored', 'standby', 'wake'];
  await f.earcons.configure(true, Object.fromEntries(names.map((name) => [name, `/${name}.wav`])));
  await Promise.resolve();
  const playing = Promise.all(names.map((name) => f.earcons.play(name)));
  f.context.state = 'suspended';
  f.time.advance(2699);
  expect(f.counts).toEqual({ stops: 0, disconnected: 0 });
  f.time.advance(1);
  await playing;
  expect(f.counts).toEqual({ stops: names.length, disconnected: names.length });
  expect(f.time.pending).toBe(0);
  expect(f.sources.every((source) => source.onended === null)).toBe(true);
});

test('a destroyed source cannot prevent timeout cleanup after its context closes', async () => {
  const f = fixture();
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  const playing = f.earcons.play('ended');
  f.failStop();
  f.context.state = 'closed';
  f.time.advance(2700);
  await playing;
  expect(f.counts).toEqual({ stops: 1, disconnected: 1 });
  expect(f.time.pending).toBe(0);
});

test('dialing loops without a duration timer and stops immediately, once', async () => {
  const f = fixture();
  await f.earcons.configure(true, { dialing: '/dialing.wav' });
  await Promise.resolve();
  f.earcons.loop('dialing');
  expect(f.sources[0]!.loop).toBe(true);
  expect(f.time.pending).toBe(0);
  f.time.advance(60000);
  expect(f.counts.stops).toBe(0);
  f.earcons.stopLoop();
  f.earcons.stopLoop();
  expect(f.ramps).toEqual([[0, 1.025]]);
  expect(f.stopTimes).toEqual([1.025]);
  f.time.advance(25);
  expect(f.counts).toEqual({ stops: 1, disconnected: 1 });
});

test('dialing respects global and per-sound off, missing sounds and suspended audio', async () => {
  const f = fixture();
  f.earcons.loop('dialing');
  await f.earcons.configure(false, { dialing: '/dialing.wav' });
  await Promise.resolve();
  f.earcons.loop('dialing');
  await f.earcons.configure(true, { dialing: '' });
  await Promise.resolve();
  f.earcons.loop('dialing');
  await f.earcons.configure(true, { dialing: '/dialing.wav' });
  await Promise.resolve();
  f.earcons.loop('missing');
  f.context.state = 'suspended';
  f.earcons.loop('dialing');
  expect(f.sources).toHaveLength(0);
  f.context.state = 'running';
  f.earcons.loop('dialing');
  await f.earcons.configure(false, {});
  await Promise.resolve();
  f.time.advance(25);
  expect(f.counts).toEqual({ stops: 1, disconnected: 1 });
});

test('dialing loads first while other slow or failed assets never delay call preparation', async () => {
  const f = fixture();
  const requested: string[] = [];
  let dialing!: (value: ArrayBuffer) => void;
  const earcons = new Earcons(
    f.context as unknown as AudioContext,
    (path) => {
      requested.push(path);
      if (path === '/dialing.wav')
        return new Promise((resolve) => {
          dialing = resolve;
        });
      if (path === '/lost.wav') return Promise.reject(new Error('offline'));
      return new Promise(() => {});
    },
    f.time.scheduler,
  );
  const configured = earcons.configure(true, {
    dialing: '/dialing.wav',
    ready: '/ready.wav',
    lost: '/lost.wav',
  });
  expect(requested).toEqual(['/dialing.wav']);
  dialing(new ArrayBuffer(1));
  await configured;
  expect(requested).toEqual(['/dialing.wav', '/ready.wav', '/lost.wav']);
  earcons.loop('dialing');
  expect(f.sources).toHaveLength(1);
  await earcons.play('ready');
  expect(f.sources).toHaveLength(1);
  earcons.stopLoop();
  f.time.advance(25);
});

test('a working pulse plays once and a cut fades it without a click', async () => {
  const f = fixture();
  expect(f.earcons.pulse('working')).toBeUndefined();
  await f.earcons.configure(true, { working: '/working.wav' });
  await Promise.resolve();
  const cut = f.earcons.pulse('working')!;
  expect(f.sources[0]!.loop).toBe(false);
  cut();
  cut();
  expect(f.ramps).toEqual([[0, 1.025]]);
  expect(f.stopTimes).toEqual([1.025]);
  const ended = f.earcons.pulse('working')!;
  f.sources[1]!.onended!();
  ended();
  expect(f.stopTimes).toEqual([1.025]);
  expect(f.time.pending).toBe(0);
  f.context.state = 'suspended';
  expect(f.earcons.pulse('working')).toBeUndefined();
});

test('the working sound loads although call sounds are off, so it can be switched on', async () => {
  const f = fixture();
  await f.earcons.configure(false, { working: '/working.wav', dialing: '/dialing.wav' });
  expect(f.earcons.pulse('working')).toBeDefined();
  f.earcons.loop('dialing');
  expect(f.sources).toHaveLength(1);
});

test('late assets from an older configuration cannot replace a disabled sound', async () => {
  const f = fixture();
  let loaded!: (value: ArrayBuffer) => void;
  const earcons = new Earcons(
    f.context as unknown as AudioContext,
    () =>
      new Promise((resolve) => {
        loaded = resolve;
      }),
    f.time.scheduler,
  );
  const old = earcons.configure(true, { dialing: '/dialing.wav' });
  await earcons.configure(false, {});
  loaded(new ArrayBuffer(1));
  await old;
  earcons.loop('dialing');
  expect(f.sources).toHaveLength(0);
});
