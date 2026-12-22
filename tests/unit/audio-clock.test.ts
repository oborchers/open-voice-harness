import { expect, test } from 'bun:test';
import type { BrowserDiagnostic } from '@ovh/core/contracts';
import { steadyAudio } from '../../apps/web/platform/audio-clock';
import { Earcons } from '../../apps/web/platform/earcons';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const origin = time.scheduler.now();
  let stalled = 0;
  const events: Omit<BrowserDiagnostic, 'at'>[] = [];
  const started: string[] = [];
  const sources: { onended: (() => void) | null }[] = [];
  const levels: { value: number }[] = [];
  const context = {
    state: 'running',
    destination: {},
    get currentTime() {
      return (time.scheduler.now() - origin - stalled) / 1000;
    },
    decodeAudioData: (data: ArrayBuffer) =>
      Promise.resolve({ duration: 2.2, name: new TextDecoder().decode(data) }),
    createGain() {
      const gain = { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} };
      levels.push(gain);
      return { gain, connect() {}, disconnect() {} };
    },
    createBufferSource() {
      const source = {
        buffer: null as { name: string } | null,
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {
          started.push(source.buffer!.name);
        },
        stop() {},
      };
      sources.push(source);
      return source;
    },
  };
  const earcons = new Earcons(
    context as unknown as AudioContext,
    (path) => Promise.resolve(new TextEncoder().encode(path).buffer),
    time.scheduler,
    (event) => events.push(event),
  );
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** Wall time passes; the audio clock renders all of it except the stalled part. */
  const pass = async (ms: number, stall = 0) => {
    for (let passed = 0; passed < ms; passed += 100) {
      // A negative stall lets the clock jump ahead by the same amount.
      if (passed < Math.abs(stall)) stalled += 100 * Math.sign(stall);
      time.advance(100);
      await flush();
    }
  };
  return {
    time,
    context: context as unknown as AudioContext,
    earcons,
    events,
    started,
    levels,
    sources,
    flush,
    pass,
  };
}

async function loaded() {
  const f = fixture();
  await f.earcons.configure(true, {
    dialing: 'dialing',
    ready: 'ready',
    ended: 'ended',
    lost: 'lost',
  });
  await f.flush();
  return f;
}

test('the connection sound starts only after the audio clock keeps pace again', async () => {
  const f = await loaded();
  let reported = 0;
  const playing = f.earcons.play(
    'ready',
    () => reported++,
    () => true,
  );
  await f.pass(400, 400);
  await f.pass(100);
  expect(f.started).toEqual([]);
  await f.pass(100);
  expect(f.started).toEqual(['ready']);
  expect(reported).toBe(1);
  f.sources[0]!.onended!();
  await playing;
  expect(f.events.at(-1)).toMatchObject({ name: 'ready', outcome: 'ended', lostMs: 0 });
});

test('a steady audio clock costs two checks and a stalled one at most four seconds', async () => {
  const f = fixture();
  let done = 0;
  void steadyAudio(f.context, f.time.scheduler).then(() => done++);
  await f.pass(100);
  expect(done).toBe(0);
  await f.pass(100);
  expect(done).toBe(1);
  void steadyAudio(f.context, f.time.scheduler).then(() => done++);
  await f.pass(3900, 3900);
  expect(done).toBe(1);
  await f.pass(100, 100);
  expect(done).toBe(2);
  expect(f.time.pending).toBe(0);
});

test('a connection sound that is no longer wanted after the wait stays silent', async () => {
  const f = await loaded();
  let wanted = true;
  const waiting = f.earcons.play('ready', undefined, () => wanted);
  wanted = false;
  await f.pass(300);
  await waiting;
  expect(f.started).toEqual([]);
  await f.earcons.configure(false, {});
  await f.earcons.play('ready', undefined, () => true);
  expect(f.events.at(-1)).toMatchObject({ outcome: 'skipped', reason: 'disabled' });
});

test('a later sound supersedes a waiting one, even if that one is wanted again', async () => {
  const f = await loaded();
  let newer = 0;
  const old = f.earcons.play(
    'ready',
    () => expect.unreachable(),
    () => true,
  );
  const next = f.earcons.play(
    'ready',
    () => newer++,
    () => true,
  );
  await f.pass(200);
  await old;
  expect(f.started).toEqual(['ready']);
  expect(newer).toBe(1);
  f.sources[0]!.onended!();
  await next;
  const waiting = f.earcons.play('ready', undefined, () => true);
  f.earcons.loop('dialing');
  await f.pass(300);
  await waiting;
  expect(f.started).toEqual(['ready', 'dialing']);
});

test('a clock that jumps ahead does not count as steady', async () => {
  const f = fixture();
  let done = false;
  void steadyAudio(f.context, f.time.scheduler).then(() => (done = true));
  await f.pass(100, -100);
  await f.pass(100);
  expect(done).toBe(false);
  await f.pass(100);
  expect(done).toBe(true);
});

test('a call sound reports the audio time lost while it played', async () => {
  const f = await loaded();
  const playing = f.earcons.play('ready');
  await f.pass(2500, 300);
  f.sources[0]!.onended!();
  await playing;
  expect(f.events.at(-1)).toMatchObject({ name: 'ready', outcome: 'ended', lostMs: 300 });
});

test('the dialing loop waits out the stall of the microphone switch and plays quietly', async () => {
  const f = await loaded();
  let dialing = true;
  f.earcons.loop('dialing', () => dialing);
  await f.pass(2700, 2700);
  expect(f.started).toEqual([]);
  await f.pass(200);
  expect(f.started).toEqual(['dialing']);
  expect(f.levels.at(-1)!.value).toBe(0.25);
  f.earcons.loop('dialing', () => dialing);
  dialing = false;
  await f.pass(300);
  expect(f.started).toEqual(['dialing']);
});

test('the connection sound replaces a dialing loop that still waits', async () => {
  const f = await loaded();
  f.earcons.loop('dialing', () => true);
  await f.pass(1000, 1000);
  void f.earcons.play('ready', undefined, () => true);
  await f.pass(1700, 1700);
  await f.pass(300);
  expect(f.started).toEqual(['ready']);
  expect(f.levels.at(-1)!.value).toBe(0.25);
});

test('a sound that does not wait keeps the level of its asset', async () => {
  const f = await loaded();
  void f.earcons.play('ended');
  await f.flush();
  expect(f.started).toEqual(['ended']);
  expect(f.levels).toEqual([]);
});
