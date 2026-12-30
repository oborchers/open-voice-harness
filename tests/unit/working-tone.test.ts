import { expect, test } from 'bun:test';
import { WorkingTone, type WaitSummary } from '../../apps/web/client/working-tone';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  const now = () => Date.parse(time.clock.now());
  const start = now();
  const plays: number[] = [];
  const state = { ready: true, cuts: 0 };
  const waits: WaitSummary[] = [];
  const tone = new WorkingTone({
    scheduler: time.scheduler,
    now,
    ready: () => state.ready,
    play: () => {
      plays.push((now() - start) / 1000);
      return () => state.cuts++;
    },
    report: (wait) => waits.push(wait),
  });
  return { time, tone, plays, state, waits };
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

test('long work thins out to one tone in 20 seconds and never falls silent while it runs', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(600_000);
  expect(f.plays.slice(0, 11)).toEqual([2, 7, 12, 17, 22, 32, 42, 52, 62, 82, 102]);
  expect(f.plays.at(-1)).toBe(582);
  expect(f.time.pending).toBe(1);
});

test('parallel work and quick follow-ups make one tone on one schedule', () => {
  const f = fixture();
  for (let second = 0; second < 8; second++) {
    f.tone.work(true);
    f.time.advance(1000);
  }
  expect(f.plays).toEqual([2, 7]);
  expect(f.time.pending).toBe(1);
});

test('a chain of model steps and short tool calls after an announcement is one wait', () => {
  const f = fixture();
  // "Let me check": the delegation starts while the voice still speaks.
  f.tone.model(true);
  f.tone.work(true);
  f.time.advance(3000);
  f.tone.model(false);
  // Thirty silent seconds: six short tool calls with thinking between them.
  for (let step = 0; step < 6; step++) {
    f.time.advance(3000);
    f.tone.work(false);
    f.time.advance(800);
    f.tone.work(true);
    f.time.advance(1200);
  }
  // Two seconds after the announcement, then on the normal gaps.
  expect(f.plays).toEqual([5, 10, 15, 20, 30]);
  // The answer.
  f.tone.work(false);
  f.tone.model(true);
  f.time.advance(10_000);
  expect(f.plays).toEqual([5, 10, 15, 20, 30]);
  expect(f.time.pending).toBe(0);
});

test('a gap in the chain neither restarts the delay nor sounds while nothing runs', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(1500);
  f.tone.work(false);
  f.time.advance(1000);
  expect(f.plays).toEqual([]);
  f.tone.work(true);
  f.time.advance(0);
  expect(f.plays).toEqual([2.5]);
});

test('a longer pause ends the chain, so the next work waits and starts small again', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(100_000);
  f.tone.work(false);
  f.time.advance(3001);
  f.tone.work(true);
  f.time.advance(7000);
  expect(f.plays.slice(-2)).toEqual([105.001, 110.001]);
});

test('a short sentence of the voice only pauses: the delay again, the gaps go on', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(25_000);
  f.tone.model(true);
  f.time.advance(1500);
  f.tone.model(false);
  f.time.advance(15_000);
  // After 22 s the gap is 10 s. It does not start again at 5 s.
  expect(f.plays.slice(4)).toEqual([22, 32]);
});

test('a request after the work has ended is a new wait, however soon it follows', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(100_000);
  f.tone.work(false);
  f.tone.user(true);
  f.time.advance(1000);
  f.tone.work(true);
  f.tone.user(false);
  f.time.advance(7000);
  expect(f.plays.slice(-2)).toEqual([103, 108]);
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

test('standby keeps it silent until the call listens again', () => {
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

test('waiting for an answer ticks every 10 seconds without a limit until it arrives', () => {
  const f = fixture();
  f.tone.work(false, true);
  f.time.advance(600_000);
  expect(f.plays.slice(0, 4)).toEqual([2, 12, 22, 32]);
  expect(f.plays.at(-1)).toBe(592);
  f.tone.work(false);
  f.time.advance(60_000);
  expect(f.plays).toHaveLength(60);
  expect(f.time.pending).toBe(0);
});

test('the change from the model working to waiting makes no second tone', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(7500);
  f.tone.work(false, true);
  f.time.advance(20_000);
  expect(f.plays).toEqual([2, 7, 17, 27]);
  expect(f.state.cuts).toBe(0);
});

test('a short pause between model steps keeps one schedule while an answer is outstanding', () => {
  const f = fixture();
  f.tone.work(true, true);
  f.time.advance(3000);
  f.tone.work(false, true);
  f.time.advance(1000);
  f.tone.work(true, true);
  f.time.advance(3000);
  expect(f.plays).toEqual([2, 7]);
  expect(f.time.pending).toBe(1);
});

test('model work during a wait keeps its own gaps and starts small', () => {
  const f = fixture();
  f.tone.work(false, true);
  f.time.advance(100_000);
  f.tone.work(true, true);
  f.time.advance(13_000);
  expect(f.plays.slice(-4)).toEqual([92, 102, 107, 112]);
  f.tone.work(false, true);
  f.time.advance(10_000);
  expect(f.plays.at(-1)).toBe(122);
});

test('speech pauses the wait and the next tone needs 2 seconds of silence', () => {
  const f = fixture();
  f.tone.work(false, true);
  f.time.advance(2000);
  f.tone.model(true);
  f.time.advance(30_000);
  expect(f.plays).toEqual([2]);
  f.tone.model(false);
  f.time.advance(1999);
  expect(f.plays).toEqual([2]);
  f.time.advance(1);
  expect(f.plays).toEqual([2, 34]);
});

test('each wait reports how many tones sounded and when the first and last did', () => {
  const f = fixture();
  f.tone.work(true);
  f.time.advance(1000);
  f.tone.work(false);
  expect(f.waits).toEqual([]);
  f.tone.work(false, true);
  f.time.advance(25_000);
  f.tone.work(false);
  expect(f.waits).toEqual([{ tones: 3, firstAgoMs: 23_000, lastAgoMs: 3000 }]);
  f.tone.work(false, true);
  f.time.advance(12_000);
  f.tone.reset();
  expect(f.waits[1]).toEqual({ tones: 1, firstAgoMs: 5000, lastAgoMs: 5000 });
});
