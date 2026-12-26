import { expect, test } from 'bun:test';
import type { BrowserDiagnostic } from '@ovh/core/contracts';
import { Earcons } from '../../apps/web/platform/earcons';
import { virtualTime } from './time';

function fixture(audioSession?: { type: string }) {
  const events: Omit<BrowserDiagnostic, 'at'>[] = [];
  const sources: { onended: (() => void) | null }[] = [];
  const time = virtualTime();
  const context = {
    state: 'running',
    currentTime: 0,
    destination: {},
    resume() {
      context.state = 'running';
      return Promise.resolve();
    },
    decodeAudioData: () => Promise.resolve({ duration: 0.1 } as AudioBuffer),
    createBufferSource() {
      const source = {
        buffer: null,
        onended: null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
      sources.push(source);
      return source;
    },
  };
  const earcons = new Earcons(
    context as unknown as AudioContext,
    () => Promise.resolve(new ArrayBuffer(1)),
    time.scheduler,
    (event) => events.push(event),
    audioSession,
  );
  return { context, events, sources, time, earcons };
}

test('earcon diagnostics distinguish disabled, missing buffer and interrupted context', async () => {
  const f = fixture();
  await f.earcons.play('ended');
  await f.earcons.configure(true, {});
  await f.earcons.play('ended');
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  f.context.state = 'interrupted';
  f.context.resume = () => Promise.reject(new Error('Audio interrupted'));
  await f.earcons.play('ended');
  expect(
    f.events.filter((event) => event.outcome === 'skipped').map((event) => event.reason),
  ).toEqual(['disabled', 'buffer_missing', 'context_not_running']);
  expect(f.events.at(-1)).toMatchObject({ name: 'ended', audioState: 'interrupted' });
  expect(f.sources).toHaveLength(0);
});

test('only the hangup tone switches to playback and resumes suspended audio before starting', async () => {
  const session = { type: 'play-and-record' };
  const f = fixture(session);
  await f.earcons.configure(true, { ended: '/ended.wav', ready: '/ready.wav' });
  await Promise.resolve();
  const ready = f.earcons.play('ready');
  expect(session.type).toBe('play-and-record');
  f.sources[0]!.onended!();
  await ready;
  f.context.state = 'suspended';
  const ending = f.earcons.play('ended');
  expect(session.type).toBe('playback');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(f.events.at(-1)).toMatchObject({
    name: 'ended',
    outcome: 'started',
    audioState: 'running',
  });
  f.sources[1]!.onended!();
  await ending;
  expect(session.type).toBe('play-and-record');
  expect(f.time.pending).toBe(0);
});

test('interrupted hangup audio resumes and restores routing for a second call after completion, timeout and skip', async () => {
  const session = { type: 'auto' };
  const f = fixture(session);
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  f.context.state = 'interrupted';
  const first = f.earcons.play('ended');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(session.type).toBe('playback');
  expect(f.context.state).toBe('running');
  f.sources[0]!.onended!();
  await first;
  expect(session.type).toBe('auto');
  session.type = 'play-and-record';
  const second = f.earcons.play('ended');
  expect(session.type).toBe('playback');
  f.time.advance(600);
  await second;
  expect(session.type).toBe('play-and-record');
  await f.earcons.configure(true, {});
  await f.earcons.play('ended');
  expect(session.type).toBe('play-and-record');
  expect(f.events.at(-1)).toMatchObject({ outcome: 'skipped', reason: 'buffer_missing' });
});

test('a stalled hangup resume is bounded and reports the existing skip reason', async () => {
  const f = fixture();
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  f.context.state = 'suspended';
  f.context.resume = () => new Promise(() => {});
  const ending = f.earcons.play('ended');
  f.time.advance(499);
  expect(f.events.at(-1)?.outcome).toBe('loaded');
  f.time.advance(1);
  await ending;
  expect(f.events.at(-1)).toMatchObject({ outcome: 'skipped', reason: 'context_not_running' });
  expect(f.sources).toHaveLength(0);
});

test('an unsupported audioSession setter does not prevent hangup playback', async () => {
  const f = fixture({
    get type() {
      return 'auto';
    },
    set type(_value: string) {
      throw new Error('Unsupported audio routing');
    },
  });
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  const ending = f.earcons.play('ended');
  f.sources[0]!.onended!();
  await ending;
  expect(f.events.at(-1)?.outcome).toBe('ended');
});

test('earcons report scheduling, natural completion and timeout without claiming hearing', async () => {
  const f = fixture();
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  const natural = f.earcons.play('ended');
  f.sources[0]!.onended!();
  await natural;
  const interrupted = f.earcons.play('ended');
  f.time.advance(600);
  await interrupted;
  expect(f.events.map((event) => event.outcome)).toEqual([
    'loaded',
    'started',
    'ended',
    'started',
    'timed_out',
  ]);
});

test('after a released microphone the hangup tone waits until the audio clock runs steadily', async () => {
  const session = { type: 'play-and-record' };
  const f = fixture(session);
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const step = async (rendered: boolean) => {
    if (rendered) f.context.currentTime += 0.1;
    f.time.advance(100);
    await settle();
  };
  const ending = f.earcons.play('ended', undefined, undefined, true);
  expect(session.type).toBe('playback');
  await settle();
  // The route change stalls the output, then the phone pauses it.
  await step(false);
  await step(true);
  expect(f.sources).toHaveLength(0);
  f.context.state = 'suspended';
  await step(true);
  expect(f.sources).toHaveLength(1);
  expect(f.context.state).toBe('running');
  f.sources[0]!.onended!();
  await ending;
  expect(session.type).toBe('play-and-record');
});

test('the sound of a closed device leaves the audio session to the next call', async () => {
  const session = { type: 'play-and-record' };
  const f = fixture(session);
  await f.earcons.configure(true, { ended: '/ended.wav' });
  await Promise.resolve();
  session.type = 'auto';
  const ending = f.earcons.play('ended');
  // The next call is over too and plays its own sound, before the first one settles.
  f.earcons.release();
  session.type = 'playback';
  f.sources[0]!.onended!();
  await ending;
  expect(session.type).toBe('playback');
});
