import { expect, test } from 'bun:test';
import { RtcVolume } from '../../apps/web/platform/rtc-volume';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const audio = { volume: 1, muted: false };
  let hidden = false;
  const clock = {
    scheduler: time.scheduler,
    now: () => Date.parse(time.clock.now()),
    hidden: () => hidden,
  };
  const volume = new RtcVolume(audio as HTMLAudioElement, clock, {});
  return {
    time,
    audio,
    volume,
    hide: () => {
      hidden = true;
    },
  };
}
test('RTC volume ramps down, holds and returns without muting; stop overrides pending recovery', () => {
  const f = fixture();
  f.volume.suspect(true);
  f.time.advance(20);
  expect(f.audio.volume).toBeCloseTo(0.625);
  f.time.advance(20);
  expect(f.audio.volume).toBe(0.25);
  expect(f.audio.muted).toBe(false);
  f.volume.suspect(false);
  f.time.advance(760);
  expect(f.audio.volume).toBeCloseTo(0.2875);
  f.volume.stop();
  expect(f.audio.muted).toBe(false);
  expect(f.audio.volume).toBeCloseTo((0.2875 * 2) / 3);
  f.time.advance(5);
  expect(f.audio.volume).toBeCloseTo((0.2875 * 2) / 3);
  f.time.advance(10);
  expect(f.audio.muted).toBe(true);
  expect(f.audio.volume).toBe(0);
  f.time.advance(2000);
  expect(f.audio.muted).toBe(true);
  expect(f.audio.volume).toBe(0);
  f.volume.suspect(true);
  f.volume.suspect(false);
  expect(f.time.pending).toBe(0);
  f.volume.resume();
  expect(f.audio).toEqual({ volume: 0, muted: false });
  f.time.advance(20);
  expect(f.audio.volume).toBe(0.5);
  f.time.advance(20);
  expect(f.audio).toEqual({ volume: 1, muted: false });
  f.volume.close();
});
test('RTC reads ERLE for duck depth and cancels all timers on close', () => {
  const f = fixture();
  f.volume.erle(0);
  f.volume.suspect(true);
  f.time.advance(40);
  expect(f.audio.volume).toBeCloseTo(0.0995268);
  f.volume.erle(undefined);
  f.time.advance(10);
  expect(f.audio.volume).toBeCloseTo(0.0995268);
  f.volume.suspect(false);
  f.volume.suspect(true);
  f.time.advance(20);
  expect(f.audio.volume).toBeCloseTo((0.0995268 + 0.25) / 2);
  f.time.advance(20);
  expect(f.audio.volume).toBeCloseTo(0.25);
  f.volume.suspect(false);
  f.time.advance(1800);
  expect(f.audio.volume).toBe(1);
  expect(f.time.pending).toBe(0);
  f.volume.suspect(true);
  f.time.advance(20);
  f.volume.close();
  const before = f.audio.volume;
  f.time.advance(1000);
  expect(f.audio.volume).toBe(before);
  expect(f.time.pending).toBe(0);
});

test('hidden RTC stops mute synchronously without a timer', () => {
  const f = fixture();
  f.volume.suspect(true);
  f.time.advance(20);
  f.hide();
  f.volume.stop();
  expect(f.audio.muted).toBe(true);
  expect(f.audio.volume).toBe(0);
  expect(f.time.pending).toBe(0);
});
test('throttled RTC stop mutes on its first overdue callback instead of waiting three callbacks', () => {
  let now = 0;
  let pending: (() => void) | undefined;
  const audio = { volume: 0.6, muted: false };
  const volume = new RtcVolume(
    audio as HTMLAudioElement,
    {
      now: () => now,
      hidden: () => false,
      scheduler: {
        after(_ms, work) {
          pending = work;
          return () => {
            pending = undefined;
          };
        },
      },
    },
    {},
  );
  audio.volume = 0.6;
  volume.stop();
  expect(audio.volume).toBeCloseTo(0.4);
  expect(audio.muted).toBe(false);
  now = 1000;
  const callback = pending!;
  pending = undefined;
  callback();
  expect(audio.muted).toBe(true);
  expect(audio.volume).toBe(0);
  expect(pending).toBeUndefined();
  volume.close();
});

test('hidden RTC recovery is audible synchronously even when timers would wait a second', () => {
  let now = 0;
  const delayed: (() => void)[] = [];
  const audio = { volume: 1, muted: false };
  const volume = new RtcVolume(
    audio as HTMLAudioElement,
    {
      now: () => now,
      hidden: () => true,
      scheduler: {
        after(_ms, work) {
          delayed.push(work);
          return () => {};
        },
      },
    },
    {},
  );
  volume.stop();
  expect(audio.muted).toBe(true);
  volume.resume();
  expect(audio).toEqual({ volume: 1, muted: false });
  expect(delayed).toHaveLength(0);
  now = 1000;
  expect(audio.volume).toBe(1);
  volume.close();
});

test('the sound key mutes the element, survives ducking and fades, and restores it', () => {
  const f = fixture();
  f.volume.silence(true);
  expect(f.audio).toEqual({ volume: 0, muted: true });
  f.volume.suspect(true);
  f.time.advance(100);
  f.volume.suspect(false);
  f.time.advance(1000);
  expect(f.audio).toEqual({ volume: 0, muted: true });
  f.volume.stop();
  f.time.advance(20);
  f.volume.resume();
  f.time.advance(100);
  expect(f.audio).toEqual({ volume: 0, muted: true });
  f.volume.silence(false);
  expect(f.audio.volume).toBeGreaterThan(0);
  f.time.advance(100);
  expect(f.audio.volume).toBe(1);
  expect(f.audio.muted).toBe(false);
});

test('fixed element volume uses mute for sound without turning suspicion into a stop', () => {
  const time = virtualTime();
  // An element that ignores volume, like Safari on iPhone.
  const audio = {
    muted: false,
    get volume() {
      return 1;
    },
    set volume(_: number) {},
  };
  const clock = { scheduler: time.scheduler, now: () => Date.parse(time.clock.now()) };
  const volume = new RtcVolume(audio as unknown as HTMLAudioElement, clock, {});
  volume.silence(true);
  expect(audio.muted).toBe(true);
  volume.suspect(true);
  time.advance(100);
  expect(audio.muted).toBe(true);
  volume.silence(false);
  expect(audio.muted).toBe(false);
  volume.stop();
  time.advance(20);
  expect(audio.muted).toBe(true);
  volume.stop();
  expect(audio.muted).toBe(true);
  time.advance(20);
  volume.silence(false);
  expect(audio.muted).toBe(true);
  volume.silence(true);
  volume.resume();
  time.advance(100);
  expect(audio.muted).toBe(true);
  volume.silence(false);
  expect(audio.muted).toBe(false);
  volume.silence(true);
  expect(audio.muted).toBe(true);
  volume.close();
});

test('the sound key keeps an element silent that reverts its volume, like Safari on iPhone', async () => {
  const time = virtualTime();
  let level = 1;
  const audio = {
    muted: false,
    get volume() {
      return level;
    },
    // Safari reports the new value and puts the old one back in a later task.
    set volume(value: number) {
      level = value;
      queueMicrotask(() => {
        level = 1;
      });
    },
  };
  const audible = async () => {
    time.advance(100);
    await Promise.resolve();
    return !audio.muted && audio.volume > 0;
  };
  const clock = { scheduler: time.scheduler, now: () => Date.parse(time.clock.now()) };
  const volume = new RtcVolume(audio as unknown as HTMLAudioElement, clock, {});
  expect(await audible()).toBe(true);
  volume.silence(true);
  expect(await audible()).toBe(false);
  // The caller speaks and interrupts, and the model answers again.
  volume.suspect(true);
  expect(await audible()).toBe(false);
  volume.suspect(false);
  volume.stop();
  expect(await audible()).toBe(false);
  volume.resume();
  expect(await audible()).toBe(false);
  volume.silence(false);
  expect(await audible()).toBe(true);
  volume.close();
});
