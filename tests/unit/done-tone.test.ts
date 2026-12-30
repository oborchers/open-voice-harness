import { expect, test } from 'bun:test';
import { DoneTone } from '../../apps/web/client/done-tone';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const now = () => Date.parse(time.clock.now());
  const start = now();
  const plays: number[] = [];
  const state = { ready: true };
  const tone = new DoneTone({
    scheduler: time.scheduler,
    now,
    ready: () => state.ready,
    play: () => plays.push((now() - start) / 1000),
  });
  return { time, tone, plays, state };
}

test('confirmations within two seconds are one sound, a later one sounds again', () => {
  const f = fixture();
  f.tone.confirm();
  f.time.advance(1999);
  f.tone.confirm();
  f.time.advance(1);
  f.tone.confirm();
  expect(f.plays).toEqual([0, 2]);
  expect(f.time.pending).toBe(0);
});

test('a sound waits until neither side speaks, and two waiting ones are one', () => {
  const f = fixture();
  f.tone.user(true);
  f.tone.model(true);
  f.tone.confirm();
  f.time.advance(1000);
  f.tone.confirm();
  f.tone.user(false);
  expect(f.plays).toEqual([]);
  f.time.advance(2000);
  f.tone.model(false);
  expect(f.plays).toEqual([3]);
  expect(f.time.pending).toBe(0);
});

test('a late sound does not swallow a confirmation that came long after its own', () => {
  const f = fixture();
  f.tone.user(true);
  f.tone.confirm();
  f.time.advance(4000);
  f.tone.user(false);
  f.time.advance(1000);
  f.tone.confirm();
  expect(f.plays).toEqual([4, 5]);
});

test('a sound that finds no pause within five seconds is dropped', () => {
  const f = fixture();
  f.tone.model(true);
  f.tone.confirm();
  f.time.advance(5000);
  f.tone.model(false);
  expect(f.plays).toEqual([]);
});

test('a call that is not ready neither sounds nor keeps a waiting sound', () => {
  const f = fixture();
  f.tone.model(true);
  f.tone.confirm();
  f.state.ready = false;
  f.tone.model(false);
  f.state.ready = true;
  f.tone.model(false);
  expect(f.plays).toEqual([]);
  expect(f.time.pending).toBe(0);
});

test('a reset forgets a waiting sound and the last one', () => {
  const f = fixture();
  f.tone.confirm();
  f.tone.user(true);
  f.time.advance(2000);
  f.tone.confirm();
  f.tone.reset();
  expect(f.plays).toEqual([0]);
  expect(f.time.pending).toBe(0);
  f.tone.confirm();
  expect(f.plays).toEqual([0, 2]);
});
