import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import {
  bringBack,
  freePlace,
  lay,
  pin,
  place,
  putAway,
  raise,
  untouched,
  type Layout,
  type Rect,
} from '../../apps/web/ui/canvas/bench-layout';

const parts = ['question', 'facts', 'draft-a', 'draft-b'];
const card: Record<string, Rect> = {
  question: { x: 0, y: 0, w: 320, h: 400 },
  facts: { x: 340, y: 0, w: 640, h: 120 },
  'draft-a': { x: 340, y: 140, w: 310, h: 500 },
  'draft-b': { x: 670, y: 140, w: 310, h: 500 },
};
const now = { rects: card, height: 660 };

const part = fc.constantFrom(...parts);
const at = fc.record({
  x: fc.integer({ min: -200, max: 1200 }),
  y: fc.integer({ min: 0, max: 900 }),
  w: fc.integer({ min: 240, max: 900 }),
  h: fc.integer({ min: 96, max: 900 }),
});
const step = fc.oneof(
  fc.record({ kind: fc.constant('move' as const), id: part, to: at }),
  fc.record({ kind: fc.constant('away' as const), id: part }),
  fc.record({ kind: fc.constant('back' as const), id: part }),
  fc.record({ kind: fc.constant('sheet' as const), id: fc.constantFrom('doc_1', 'doc_2') }),
);
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

function apply(layout: Layout, done: Step): Layout {
  const pinned = pin(layout, now.rects, now.height);
  if (done.kind === 'move') return place(raise(pinned, done.id), done.id, done.to);
  if (done.kind === 'away') return putAway(pinned, { id: done.id, name: done.id });
  if (done.kind === 'back') return bringBack(pinned, done.id);
  return lay(pinned, done.id, now, 'question');
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('the layout of a workbench', () => {
  test('a step moves at most the part that it names', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        let layout = untouched;
        for (const done of steps) {
          const before = pin(layout, now.rects, now.height).pinned!.rects;
          layout = apply(layout, done);
          for (const [id, rect] of Object.entries(before))
            if (id !== done.id) expect(layout.pinned!.rects[id]).toEqual(rect);
        }
      }),
    );
  });

  test('a part is put away once and comes back where it was', () => {
    const name = { id: 'facts', name: 'Facts' };
    const away = putAway(putAway(pin(untouched, now.rects, now.height), name), name);
    expect(away.away).toEqual([name]);
    const back = bringBack(away, 'facts');
    expect(back.away).toEqual([]);
    expect(back.pinned!.rects).toEqual(card);
  });

  test('a sheet takes the room of a part that was put away, which comes back on top', () => {
    const without = putAway(pin(untouched, now.rects, now.height), { id: 'draft-b', name: 'B' });
    const laid = lay(without, 'doc_1', now, 'question');
    expect(overlaps(laid.pinned!.rects['doc_1']!, card['draft-b']!)).toBe(true);
    expect(bringBack(laid, 'draft-b').front.at(-1)).toBe('draft-b');
  });

  test('a sheet leaves again instead of waiting to come back', () => {
    const laid = lay(untouched, 'doc_1', now, 'question');
    expect(laid.added).toEqual(['doc_1']);
    expect(lay(laid, 'doc_1', now, 'question')).toBe(laid);
    const gone = putAway(laid, { id: 'doc_1', name: 'Notes' });
    expect([gone.added, gone.away]).toEqual([[], []]);
    // Laid down again it takes the place that it had.
    const again = lay(gone, 'doc_1', now, 'question');
    expect(again.pinned!.rects['doc_1']).toEqual(laid.pinned!.rects['doc_1']);
  });

  test('a new part takes a free spot and covers nothing', () => {
    fc.assert(
      fc.property(fc.array(at, { maxLength: 8 }), (rects) => {
        const taken = Object.fromEntries(rects.map((rect, i) => [String(i), rect]));
        const spot = freePlace(taken, taken['0']);
        for (const rect of rects) expect(overlaps(rect, spot)).toBe(false);
      }),
    );
  });

  test('the first change pins, and later ones keep what was pinned', () => {
    expect(place(untouched, 'facts', card['facts']!)).toBe(untouched);
    const pinned = pin(untouched, now.rects, now.height);
    expect(pin(pinned, {}, 0)).toBe(pinned);
  });
});
