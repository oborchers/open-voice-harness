import { expect, test } from 'bun:test';
import fc from 'fast-check';
import type { CanvasCommand, CanvasItem, DecisionPut } from '@ovh/core/contracts';
import { canvas, desk, user } from './canvas-helper';

const author = { principal: 'planner', name: 'planner' };
const topics = ['Kitchen', 'Garden', 'Office', 'Car', 'Holiday', undefined];
const zones = ['left', 'bottom', 'top_right', 'all', 'center'] as const;
const start = 40;

const kinds = [
  'arrive',
  'retopic',
  'answer',
  'again',
  'open',
  'move',
  'resize',
  'tile',
  'restore',
  'tidy',
  'close',
  'undo',
  'redo',
] as const;
const step = fc.record({
  // Answering, arriving and asking again come more often: together they crowd a freed place.
  kind: fc.oneof(
    {
      weight: 2,
      arbitrary: fc.constantFrom('arrive' as const, 'answer' as const, 'again' as const),
    },
    { weight: 3, arbitrary: fc.constantFrom(...kinds) },
  ),
  pick: fc.nat(63),
  topic: fc.nat(topics.length - 1),
  x: fc.nat(95),
  y: fc.nat(200),
  w: fc.integer({ min: 12, max: 96 }),
});
type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;

/** Commands and changes of content that arrange by themselves. */
const automatic: readonly Step['kind'][] = ['arrive', 'retopic', 'again', 'open', 'tidy'];
/** Those of them that may only touch the one item that they are about. */
const alone: readonly Step['kind'][] = ['arrive', 'retopic', 'again', 'open'];

const covering = (items: CanvasItem[]) => {
  const held = items.filter((item) => {
    const view = desk(item);
    return !item.settled && view?.x !== undefined && !view.shelved;
  });
  const pairs = new Set<string>();
  for (const a of held)
    for (const b of held) {
      const [p, q] = [desk(a), desk(b)];
      if (a.id >= b.id || a.topic !== b.topic) continue;
      if (p.x! < q.x! + q.w! && q.x! < p.x! + p.w! && p.y! < q.y! + q.h! && q.y! < p.y! + p.h!)
        pairs.add(`${a.id} ${b.id}`);
    }
  return pairs;
};
const places = (items: CanvasItem[]) =>
  new Map(
    items.map((item) => {
      const view = desk(item);
      return [item.id, JSON.stringify([view?.x, view?.y, view?.w, view?.h])];
    }),
  );

function scene(folder: string, made: ReturnType<typeof canvas>) {
  const { decisions } = made.store.workspace;
  const run = made.workspace(folder);
  const keys: { key: string; topic: string | undefined; question: number }[] = [];
  let requests = 0;
  const answered: number[] = [];
  const put = (entry: (typeof keys)[number]) => {
    const content: DecisionPut = {
      key: entry.key,
      question: `${entry.key} ${entry.question}?`,
      options: [{ id: 'A', label: 'Yes' }],
      ...(entry.topic && { topic: entry.topic }),
    };
    return decisions.put(folder, content, author).decision;
  };
  const arrive = (topic: number) => {
    const entry = { key: `q${keys.length}`, topic: topics[topic], question: 0 };
    keys.push(entry);
    put(entry);
  };
  const answer = (pick: number) => {
    const { id, state, revision } = put(keys[pick % keys.length]!);
    if (state !== 'open') return;
    const given = { kind: 'answer' as const, option_ids: ['A'], request_id: `a${++requests}` };
    decisions.answer(folder, id, { revision, ...given });
    answered.push(pick % keys.length);
  };
  const list = () => run({ action: 'list' }, user).items;
  return { run, keys, answered, put, arrive, answer, list };
}

function command(next: Step, items: CanvasItem[]): CanvasCommand | undefined {
  if (next.kind === 'undo' || next.kind === 'redo' || next.kind === 'tidy')
    return { action: next.kind };
  const item = items[next.pick % (items.length || 1)]?.number;
  if (item === undefined) return;
  const made: Partial<Record<Step['kind'], CanvasCommand>> = {
    open: { action: 'open', item },
    move: { action: 'move', item, x: next.x, y: next.y },
    resize: { action: 'resize', item, w: next.w, h: 20 },
    tile: { action: 'tile', item, zone: zones[next.x % zones.length]! },
    restore: { action: 'tile', item, restore: true },
    close: { action: 'close', item },
  };
  return made[next.kind];
}

const refusals = /nothing to (take back|redo)|no size from before|is not on the canvas/;

function apply(at: ReturnType<typeof scene>, next: Step, items: CanvasItem[]): void {
  // What was answered is what asks again.
  const again = next.kind === 'again' ? at.answered[next.pick % at.answered.length] : undefined;
  const entry = at.keys[again ?? next.pick % at.keys.length]!;
  if (next.kind === 'arrive') return at.arrive(next.topic);
  if (next.kind === 'answer') return at.answer(next.pick);
  if (next.kind === 'retopic') entry.topic = topics[next.topic];
  if (next.kind === 'again') entry.question++;
  if (next.kind === 'retopic' || next.kind === 'again') return void at.put(entry);

  const made = command(next, items);
  if (!made) return;
  try {
    at.run(made, user);
  } catch (error) {
    expect((error as Error).message).toMatch(refusals);
  }
}

function check(next: Step, before: CanvasItem[], after: CanvasItem[]): void {
  for (const item of after) {
    const view = desk(item);
    if (view?.x === undefined) continue;
    expect(view.x >= 0 && view.y! >= 0 && view.x + view.w! <= 96).toBe(true);
  }
  if (automatic.includes(next.kind)) {
    const old = covering(before);
    for (const pair of covering(after)) expect(old).toContain(pair);
  }
  if (!alone.includes(next.kind)) return;
  const now = places(after);
  const changed = [...places(before)].filter(([id, place]) => now.has(id) && now.get(id) !== place);
  expect(changed.length).toBeLessThanOrEqual(1);
}

test('random sequences over several topics: nothing automatic covers or moves another item', () => {
  const made = canvas();
  made.store.workspace.followPreview(() => true);
  let folder = 0;
  fc.assert(
    fc.property(fc.array(step, { minLength: 1, maxLength: 40 }), (steps) => {
      const at = scene(`/topics-${++folder}`, made);
      for (let index = 0; index < start; index++) at.arrive(index % topics.length);
      expect(covering(at.list())).toEqual(new Set());
      for (const next of steps) {
        const before = at.list();
        apply(at, next, before);
        check(next, before, at.list());
      }
    }),
    { numRuns: 60 },
  );
}, 300_000);
