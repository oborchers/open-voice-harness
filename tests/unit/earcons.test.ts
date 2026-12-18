import { expect, test } from 'bun:test';
import { Earcons } from '../../apps/web/platform/earcons';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  let stops = 0;
  let disconnected = 0;
  let stopFails = false;
  const sources: { onended: (() => void) | null; loop: boolean }[] = [];
  const context = {
    state: 'running',
    destination: {},
    decodeAudioData: () => Promise.resolve({ duration: 2.2 } as AudioBuffer),
    createBufferSource() {
      const source = {
        buffer: null as AudioBuffer | null,
        loop: false,
        onended: null as (() => void) | null,
        connect() {},
        start() {},
        stop() {
          stops++;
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
  f.earcons.loop('dialing');
  expect(f.sources[0]!.loop).toBe(true);
  expect(f.time.pending).toBe(0);
  f.time.advance(60000);
  expect(f.counts.stops).toBe(0);
  f.earcons.stopLoop();
  f.earcons.stopLoop();
  expect(f.counts).toEqual({ stops: 1, disconnected: 1 });
});

test('dialing respects global and per-sound off, missing sounds and suspended audio', async () => {
  const f = fixture();
  f.earcons.loop('dialing');
  await f.earcons.configure(false, { dialing: '/dialing.wav' });
  f.earcons.loop('dialing');
  await f.earcons.configure(true, { dialing: '' });
  f.earcons.loop('dialing');
  await f.earcons.configure(true, { dialing: '/dialing.wav' });
  f.earcons.loop('missing');
  f.context.state = 'suspended';
  f.earcons.loop('dialing');
  expect(f.sources).toHaveLength(0);
  f.context.state = 'running';
  f.earcons.loop('dialing');
  await f.earcons.configure(false, {});
  expect(f.counts).toEqual({ stops: 1, disconnected: 1 });
});
