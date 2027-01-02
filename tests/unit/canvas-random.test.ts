import { expect, test } from 'bun:test';
import fc from 'fast-check';
import type { CanvasCommand, CanvasItem } from '@ovh/core/contracts';
import { agent, canvas, desk, shown, user } from './canvas-helper';

const zones = [
  'left',
  'bottom',
  'top_right',
  'center_third',
  'right_two_thirds',
  'all',
  'center',
] as const;
const onMany = ['close', 'shelve', 'pin', 'unpin', 'fold', 'unfold'] as const;

interface Step {
  kind: CanvasCommand['action'] | 'others' | 'moveSet' | 'openSet' | 'undoBy' | 'undoSince';
  pick: number;
  second: number;
  x: number;
  y: number;
  w: number;
  h: number;
  by: typeof agent;
}

const pick = fc.nat(7);
const kinds: fc.Arbitrary<Step['kind']> = fc.oneof(
  { weight: 6, arbitrary: fc.constant('open' as const) },
  { weight: 3, arbitrary: fc.constant('undo' as const) },
  fc.constantFrom('undoBy', 'undoSince'),
  fc.constantFrom('redo', 'tidy', 'tile', 'swap', 'group', 'ungroup', 'moveSet', 'openSet'),
  fc.constantFrom('move', 'resize', 'raise', 'lower', 'zoom', 'others', ...onMany),
  { weight: 2, arbitrary: fc.constant('assign' as const) },
);
const step: fc.Arbitrary<Step> = fc.record({
  kind: kinds,
  pick,
  second: pick,
  x: fc.nat(95),
  y: fc.nat(53),
  w: fc.integer({ min: 12, max: 96 }),
  h: fc.integer({ min: 8, max: 54 }),
  by: fc.constantFrom(agent, user),
});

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

function picked(step: Step, items: CanvasItem[]) {
  const visible = shown({ seq: 0, items });
  const any = items[step.pick % (items.length || 1)]?.number;
  const window = visible[step.pick % (visible.length || 1)]?.number;
  const other = visible[step.second % (visible.length || 1)]?.number;
  return { any, window, other };
}

type Make = (step: Step, items: CanvasItem[]) => CanvasCommand | undefined;
const onWindow =
  (make: (step: Step, item: number) => CanvasCommand): Make =>
  (step, items) => {
    const { window } = picked(step, items);
    return window === undefined ? undefined : make(step, window);
  };
const onPair =
  (make: (item: number, other: number) => CanvasCommand): Make =>
  (step, items) => {
    const { window, other } = picked(step, items);
    if (window === undefined || other === undefined || window === other) return;
    return make(window, other);
  };
const topicNames = ['Kitchen', 'Garden', 'Trips'] as const;

/** One item under another topic, or a topic in use renamed or joined with another. */
const assign: Make = (step, items) => {
  const topic = topicNames[step.second % topicNames.length]!;
  const inUse = items.flatMap((item) => item.topic ?? []);
  const from = inUse[step.pick % (inUse.length || 1)];
  if (step.x % 2 && from !== undefined && from !== topic) return { action: 'assign', from, topic };
  const { any } = picked(step, items);
  return any === undefined ? undefined : { action: 'assign', item: any, topic };
};

const inSet = (items: CanvasItem[]) => items.some((item) => item.set === 'group');

const makers: Record<Exclude<Step['kind'], 'open' | (typeof onMany)[number]>, Make> = {
  assign,
  list: () => undefined,
  enlarge: () => undefined,
  restore: () => undefined,
  focus: () => undefined,
  overview: () => undefined,
  // Handing a thing on arranges nothing.
  send: () => undefined,
  withdraw: () => undefined,
  undo: () => ({ action: 'undo' }),
  redo: () => ({ action: 'redo' }),
  undoBy: (step) => ({ action: 'undo', by: step.pick % 2 ? 'agent' : 'operator' }),
  undoSince: (step) => ({ action: 'undo', since: step.x % 12 }),
  tidy: (step) => ({ action: 'tidy', sizes: step.pick % 2 ? 'keep' : 'default' }),
  move: onWindow((step, item) => ({ action: 'move', item, x: step.x, y: step.y })),
  resize: onWindow((step, item) => ({ action: 'resize', item, w: step.w, h: step.h })),
  zoom: onWindow((step, item) => ({ action: 'zoom', item, step: step.pick % 2 ? 1 : -1 })),
  tile: onWindow((step, item) => ({ action: 'tile', item, zone: zones[step.second % 7]! })),
  swap: onPair((item, other) => ({ action: 'swap', items: [item, other] })),
  raise: onPair((item, over) => ({ action: 'raise', item, over })),
  lower: onPair((item, under) => ({ action: 'lower', item, under })),
  group: onPair((item, other) => ({ action: 'group', items: [item, other], name: 'group' })),
  ungroup: (_, items) => (inSet(items) ? { action: 'ungroup', name: 'group' } : undefined),
  moveSet: (step, items) =>
    shown({ seq: 0, items }).some((item) => item.set === 'group')
      ? { action: 'move', set: 'group', x: step.x, y: step.y }
      : undefined,
  openSet: (_, items) => (inSet(items) ? { action: 'open', set: 'group' } : undefined),
  others: onWindow((_, item) => ({ action: 'shelve', item, others: true })),
};

function command(step: Step, refs: string[], items: CanvasItem[]): CanvasCommand | undefined {
  const { kind } = step;
  if (kind === 'open') return { action: 'open', ref: refs[step.pick % refs.length]! };
  const many = onMany.find((action) => action === kind);
  if (!many) return makers[kind as keyof typeof makers](step, items);
  const { any, window } = picked(step, items);
  const item = many === 'shelve' ? window : any;
  const target = items.find((entry) => entry.number === item);
  if (item === undefined || (many !== 'close' && !target?.on_canvas)) return;
  return { action: many, items: [item] };
}

const arrangement = (items: CanvasItem[]) =>
  items.map(({ ref, number, on_canvas, pinned, set, views }) => ({
    ref,
    number,
    on_canvas,
    pinned,
    set,
    views,
  }));

/** New overlaps that a command may not make: none by open and tidy, by tile only with itself. */
function checkOverlap(made: CanvasCommand, before: CanvasItem[], after: CanvasItem[]) {
  if (!['open', 'tidy', 'tile'].includes(made.action)) return;
  const old = overlapping(shown({ seq: 0, items: before }));
  const own = made.action === 'tile' && before.find((item) => item.number === made.item)!.id;
  for (const pair of overlapping(shown({ seq: 0, items: after })))
    if (!own || !pair.includes(own)) expect(old).toContain(pair);
}

function checkGrid(items: CanvasItem[]) {
  const numbers = items.map((item) => item.number);
  expect(new Set(numbers).size).toBe(numbers.length);
  for (const item of shown({ seq: 0, items })) {
    const { x, y, w, h } = desk(item);
    // A field holds at the sides and grows downward.
    expect(x! >= 0 && y! >= 0 && x! + w! <= 96 && h! <= 54).toBe(true);
  }
}

const attempt = <T>(work: () => T): T | undefined => {
  try {
    return work();
  } catch (error) {
    expect((error as Error).message).toMatch(/nothing to (take back|redo)/);
  }
};

test('1000 random sequences: no automatic command covers a window, no key acts twice', () => {
  const { workspace, text } = canvas();
  let folder = 0;
  let opened = 0;
  fc.assert(
    fc.property(fc.array(step, { minLength: 1, maxLength: 20 }), (steps) => {
      const name = `/random-${++folder}`;
      const run = workspace(name);
      const refs = Array.from({ length: 8 }, () => text('Text', name));
      const list = () => run({ action: 'list' }).items;
      // A selective undo that met a conflict may leave something that no later undo reaches.
      let selective = false;
      steps.forEach((next, index) => {
        const items = list();
        const made = command(next, refs, items);
        if (!made) return;
        const keyed = { ...made, request_id: `r${index}` };
        const result = attempt(() => run(keyed, next.by));
        if (!result) return;
        selective ||= made.by !== undefined || made.since !== undefined;
        const after = list();
        expect(run(keyed, next.by)).toEqual(result);
        expect(list()).toEqual(after);
        checkGrid(after);
        checkOverlap(made, items, after);
        if (made.action === 'open') opened++;
        // Taking the command back and doing it again ends where it was.
        if (made.action === 'undo' || made.action === 'redo' || next.x % 4) return;
        if (!attempt(() => run({ action: 'undo' }, next.by))) return;
        attempt(() => run({ action: 'redo' }, next.by));
        expect(arrangement(list())).toEqual(arrangement(after));
      });
      // Every command taken back, newest first, leaves an empty canvas. Only the user takes back
      // every correction.
      while (attempt(() => run({ action: 'undo' }, user)));
      checkGrid(list());
      if (!selective) expect(list()).toEqual([]);
    }),
    { numRuns: 1000 },
  );
  expect(opened).toBeGreaterThan(1000);
}, 300_000);
