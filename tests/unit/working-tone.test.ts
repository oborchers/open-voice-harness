import { expect, test } from 'bun:test';
import { WorkingTone } from '../../apps/web/client/working-tone';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const now = () => Date.parse(time.clock.now());
  const start = now();
  const plays: number[] = [];
  const state = { ready: true, cuts: 0 };
  const tone = new WorkingTone({
    scheduler: time.scheduler,
    now,
    ready: () => state.ready,
    play: () => {
      plays.push((now() - start) / 1000);
      return () => state.cuts++;
    },
  });
  return { time, tone, plays, state };
}

test('a quick call stays silent and leaves no timer', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(1999);
  f.tone.work(false);
  f.time.advance(60_000);
  expect(f.plays).toEqual([]);
  expect(f.time.pending).toBe(0);
});

test('long work thins out and ends after three minutes', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(600_000);
  expect(f.plays).toEqual([2, 7, 12, 17, 22, 32, 42, 52, 62, 82, 102, 122, 142, 162]);
  expect(f.time.pending).toBe(0);
});

test('parallel work makes one tone and quick follow-ups cannot postpone a due one', () => {
  const f = fixture();
  for (let second = 0; second < 8; second++) {
    f.tone.work(true);
    f.time.advance(1000);
  }
  expect(f.plays).toEqual([2, 7]);
  expect(f.time.pending).toBe(1);
});

test('work that joins late brings the tone back after the normal delay', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(300_000);
  f.tone.work(true);
  f.time.advance(7000);
  expect(f.plays.slice(-2)).toEqual([302, 307]);
});

test('a result cuts the sounding tone at once and ends the series', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(2000);
  f.tone.work(false);
  f.time.advance(60_000);
  expect(f.plays).toEqual([2]);
  expect(f.state.cuts).toBe(1);
  expect(f.time.pending).toBe(0);
});

test.each(['user', 'model'] as const)(
  'speech of the %s cuts the tone, keeps it quiet and then waits the delay again',
  (side) => {
    const f = fixture();
    f.tone.work(true);
    f.time.advance(2000);
    f.tone[side](true);
    expect(f.state.cuts).toBe(1);
    f.tone.work(true);
    f.time.advance(20_000);
    expect(f.plays).toEqual([2]);
    f.tone[side](false);
    f.time.advance(1999);
    expect(f.plays).toEqual([2]);
    f.time.advance(1);
    expect(f.plays).toEqual([2, 24]);
  },
);

test('short speech does not bring the next tone closer than the current gap', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(3000);
  f.tone.model(true);
  f.time.advance(500);
  f.tone.model(false);
  f.time.advance(3500);
  expect(f.plays).toEqual([2, 7]);
});

test('standby and a lost connection keep it silent until the call listens again', () => {
  const f = fixture();
  f.state.ready = false;
  f.tone.work(true);
  f.time.advance(10_000);
  expect(f.plays).toEqual([]);
  f.state.ready = true;
  f.time.advance(2000);
  expect(f.plays).toEqual([12]);
});

test('a reset forgets the work and the speech of the last call', () => {
  const f = fixture();
  f.tone.work(true);
  f.tone.user(true);
  f.tone.reset();
  f.time.advance(10_000);
  expect(f.plays).toEqual([]);
  f.tone.work(true);
  f.time.advance(2000);
  expect(f.plays).toEqual([12]);
});
