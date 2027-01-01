import { expect, test } from 'bun:test';
import fc from 'fast-check';
import type { CanvasCommand, CanvasItem } from '@ovh/core/contracts';
import { agent, canvas, desk, shown, user } from './canvas-helper';

type Step =
  | { kind: 'open'; pick: number; by: typeof agent }
  | { kind: 'move'; pick: number; x: number; y: number }
  | { kind: 'resize'; pick: number; w: number; h: number }
  | { kind: 'shelve' | 'close'; pick: number };

const pick = fc.nat(7);
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('open' as const),
      pick,
      by: fc.constantFrom(agent, user),
    }),
  },
  fc.record({ kind: fc.constant('move' as const), pick, x: fc.nat(95), y: fc.nat(53) }),
  fc.record({
    kind: fc.constant('resize' as const),
    pick,
    w: fc.integer({ min: 12, max: 96 }),
    h: fc.integer({ min: 8, max: 54 }),
  }),
  fc.record({ kind: fc.constantFrom('shelve' as const, 'close' as const), pick }),
);

/** Which windows on the desk cover each other, as pairs of item IDs. */
function overlapping(items: CanvasItem[]): Set<string> {
  const pairs = new Set<string>();
  for (const a of items)
    for (const b of items) {
      const [p, q] = [desk(a), desk(b)];
      if (
        a.id < b.id &&
        p.x! < q.x! + q.w! &&
        q.x! < p.x! + p.w! &&
        p.y! < q.y! + q.h! &&
        q.y! < p.y! + p.h!
      )
        pairs.add(`${a.id} ${b.id}`);
    }
  return pairs;
}

function command(step: Step, refs: string[], items: CanvasItem[]): CanvasCommand | undefined {
  if (step.kind === 'open') return { action: 'open', ref: refs[step.pick % refs.length]! };
  const visible = shown({ seq: 0, items });
  const target = (step.kind === 'close' ? items : visible)[step.pick];
  if (!target) return;
  const item = target.number!;
  if (step.kind === 'move') return { action: 'move', item, x: step.x, y: step.y };
  if (step.kind === 'resize') return { action: 'resize', item, w: step.w, h: step.h };
  return { action: step.kind, item };
}

test('1000 random sequences: no automatic command covers a window, no key acts twice', () => {
  const { workspace, text } = canvas();
  let folder = 0;
  let opened = 0;
  fc.assert(
    fc.property(fc.array(step, { minLength: 1, maxLength: 14 }), (steps) => {
      const name = `/random-${++folder}`;
      const run = workspace(name);
      const refs = Array.from({ length: 8 }, () => text('Text', name));
      steps.forEach((next, index) => {
        const items = run({ action: 'list' }).items;
        const made = command(next, refs, items);
        if (!made) return;
        const by = next.kind === 'open' ? next.by : agent;
        const keyed = { ...made, request_id: `r${index}` };
        const result = run(keyed, by);
        const after = run({ action: 'list' });
        expect(run(keyed, by)).toEqual(result);
        expect(run({ action: 'list' })).toEqual(after);
        const numbers = after.items.map((item) => item.number);
        expect(new Set(numbers).size).toBe(numbers.length);
        if (next.kind !== 'open') return;
        opened++;
        const before = overlapping(shown({ seq: 0, items }));
        for (const pair of overlapping(shown(after))) expect(before).toContain(pair);
      });
    }),
    { numRuns: 1000 },
  );
  expect(opened).toBeGreaterThan(1000);
}, 120_000);
