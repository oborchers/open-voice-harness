import { expect, test } from 'bun:test';
import type { ConversationView, TranscriptEntry } from '@ovh/core/contracts';
import { runOf, withLatest, withNewer, withOlder } from '../../apps/web/state/history-window';

const entry = (sequence: number) => ({ sequence }) as TranscriptEntry;
const view = (from: number, to: number, edges: Partial<ConversationView> = {}) =>
  ({
    entries: Array.from({ length: to - from + 1 }, (_, index) => entry(from + index)),
    ...edges,
  }) as ConversationView;
const sequences = (run: { entries: TranscriptEntry[] }) => run.entries.map((e) => e.sequence);

test('an older window goes in front and takes over the older edge', () => {
  const run = runOf(view(51, 100, { previousCursor: 51 }));
  const more = withOlder(run, view(1, 50));
  expect(sequences(more)).toEqual(Array.from({ length: 100 }, (_, index) => index + 1));
  expect(more.older).toBeUndefined();
});

test('a newer window extends the run and takes over the newer edge', () => {
  const run = runOf(view(1, 50, { nextCursor: 50 }));
  const more = withNewer(run, view(51, 60));
  expect(sequences(more)).toHaveLength(60);
  expect(more.newer).toBeUndefined();
  expect(more.older).toBeUndefined();
});

test('the newest window joins an overlapping run and keeps the older entries', () => {
  const run = runOf(view(1, 100, { previousCursor: 1 }));
  const next = withLatest(run, view(81, 120, { previousCursor: 81 }));
  expect(sequences(next)).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
  expect(next.older).toBe(1);
  expect(next.newer).toBeUndefined();
});

test('the newest window replaces a run that it does not reach, so no gap is hidden', () => {
  const run = runOf(view(1, 50));
  const next = withLatest(run, view(151, 200, { previousCursor: 151 }));
  expect(sequences(next)[0]).toBe(151);
  expect(next.older).toBe(151);
});
