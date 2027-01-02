/** Where things lie when they are looked at from afar: nothing moves for what arrives. */
import { expect, test } from 'bun:test';
import fc from 'fast-check';
import { cardLayer, close, frameOn, worldLayer } from '../../apps/web/ui/canvas/camera';
import {
  arrange,
  empty,
  laneOf,
  lanesAcross,
  layOut,
  placeOf,
  slots,
  type Layout,
  type Lying,
  type Rect,
  type Shape,
} from '../../apps/web/ui/canvas/fields';
import { lists } from '../../apps/web/ui/canvas/model';
import { tilesOf } from '../../apps/web/ui/canvas/tiles';
import { decision, decisionId } from './web-canvas-fixtures';

const thing = (id: string, area: string | undefined, topic: string, slot?: number): Lying => ({
  id,
  area,
  topic,
  ...(slot === undefined ? {} : { place: placeOf(slot) }),
});

const look = (shape: Shape, things: Lying[], watched: boolean) => {
  const next = arrange(shape, things, { watched, across: 2 });
  return { shape: next, layout: layOut(next, things) };
};

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function assertApart({ tiles }: Layout) {
  const rects = [...tiles.values()];
  for (const [at, rect] of rects.entries())
    for (const other of rects.slice(at + 1)) expect(overlaps(rect, other)).toBe(false);
}

/** What arrives takes the first free place of its lane, as the core gives it. */
function arrive(things: Lying[], id: string, area: string | undefined, topic: string) {
  const held = slots(things);
  const taken = new Set(
    things.filter((one) => one.area === area && one.topic === topic).map((one) => held.get(one.id)),
  );
  let slot = 0;
  while (taken.has(slot)) slot += 1;
  return [...things, thing(id, area, topic, slot)];
}

const areas = [undefined, 'Business', 'Private', 'Club'];
const topics = ['', 'Roof', 'Fair', 'News', 'Garden', 'School'];
const steps = fc.array(
  fc.record({
    answer: fc.boolean(),
    area: fc.constantFrom(...areas),
    topic: fc.constantFrom(...topics),
    which: fc.nat(),
  }),
  { minLength: 1, maxLength: 60 },
);

test('while the user looks from afar, arrivals and answers move no tile and no heading', () => {
  fc.assert(
    fc.property(steps, steps, (before, after) => {
      let things: Lying[] = [];
      let made = 0;
      const apply = ({ answer, area, topic, which }: (typeof before)[number]) => {
        if (!answer) things = arrive(things, String(++made), area, topic);
        else if (things.length) {
          const gone = things[which % things.length]!;
          things = things.filter((one) => one !== gone);
        }
      };
      before.forEach(apply);
      let { shape, layout } = look(empty, things, false);
      for (const step of after) {
        apply(step);
        const next = look(shape, things, true);
        for (const [id, rect] of next.layout.tiles)
          if (layout.tiles.has(id)) expect(rect).toEqual(layout.tiles.get(id)!);
        const lanes = (value: Layout) =>
          new Map(value.areas.flatMap((a) => a.lanes.map((l) => [l.key, [l.rect.x, l.rect.y]])));
        for (const [key, at] of lanes(layout)) expect(lanes(next.layout).get(key)!).toEqual(at);
        assertApart(next.layout);
        ({ shape, layout } = next);
      }
      // The next ride makes room for everything that waits.
      const ride = look(shape, things, false);
      expect(ride.layout.tiles.size).toBe(things.length);
      assertApart(ride.layout);
    }),
    { numRuns: 200 },
  );
});

test('a topic with one thing gives its tile the room of the heading', () => {
  const alone = look(empty, [thing('a', 'Business', 'Roof', 0)], false);
  const pair = look(
    alone.shape,
    [thing('a', 'Business', 'Roof', 0), thing('b', 'Business', 'Roof', 1)],
    false,
  );
  const [before, after] = [alone.layout.tiles.get('a')!, pair.layout.tiles.get('a')!];
  expect(before.h).toBeGreaterThan(after.h);
  expect(before.y + before.h).toBe(after.y + after.h);
});

test('while it is looked at, a second thing of such a topic waits for the next ride', () => {
  const one = [thing('a', 'Business', 'Roof', 0)];
  const two = [...one, thing('b', 'Business', 'Roof', 1)];
  const first = look(empty, one, false);
  const watched = look(first.shape, two, true);
  expect([...watched.layout.tiles.keys()]).toEqual(['a']);
  expect(watched.layout.tiles.get('a')).toEqual(first.layout.tiles.get('a'));
  expect([...look(watched.shape, two, false).layout.tiles.keys()]).toEqual(['a', 'b']);
});

test('what was answered leaves its place empty and the others where they were', () => {
  const all = [0, 1, 2].map((slot) => thing(`t${slot}`, 'Private', 'Garden', slot));
  const first = look(empty, all, false);
  const rest = [all[0]!, all[2]!];
  const after = look(first.shape, rest, false);
  for (const one of rest)
    expect(after.layout.tiles.get(one.id)).toEqual(first.layout.tiles.get(one.id));
});

test('two things on one place both show, and one without a place goes below', () => {
  const things = [
    thing('a', undefined, 'Roof', 1),
    thing('b', undefined, 'Roof', 1),
    thing('c', undefined, 'Roof'),
  ];
  expect([...slots(things)]).toEqual([
    ['a', 1],
    ['b', 2],
    ['c', 3],
  ]);
});

test('a wide screen has more lanes side by side, and one area alone twice as many', () => {
  expect(lanesAcross({ w: 1440, h: 900 })).toBe(2);
  expect(lanesAcross({ w: 2560, h: 1067 })).toBe(3);
  const one = [thing('a', 'Business', 'Roof', 0)];
  expect(arrange(empty, one, { watched: false, across: 2 }).across).toBe(4);
  const both = [...one, thing('b', 'Private', 'Fair', 0)];
  expect(arrange(empty, both, { watched: false, across: 2 }).across).toBe(2);
});

test('the lane of a tile is the one it lies in', () => {
  const things = [thing('a', 'Business', 'Roof', 0), thing('b', 'Business', 'Fair', 0)];
  const { layout } = look(empty, things, false);
  expect(laneOf(layout, layout.tiles.get('b')!)?.topic).toBe('Fair');
});

test('the card lies in its tile from every far camera, also half way through a ride', () => {
  const stage = { w: 1200, h: 740 };
  const tile = { x: 300, y: 100, w: 240, h: 112 };
  const at = close(tile, stage);
  const far = frameOn({ x: 0, y: 0, w: 1600, h: 900 }, stage, 1.3);
  const half = { x: (at.x + far.x) / 2, y: (at.y + far.y) / 2, k: (at.k + far.k) / 2 };
  for (const camera of [at, far, half]) {
    const layer = cardLayer(camera, at);
    // A point of the card, drawn by its layer, lands where the world puts the same point.
    const point = { x: 100, y: 50 };
    const world = { x: (point.x - at.x) / at.k, y: (point.y - at.y) / at.k };
    expect(layer.x + layer.k * point.x).toBeCloseTo(camera.x + camera.k * world.x);
    expect(layer.y + layer.k * point.y).toBeCloseTo(camera.y + camera.k * world.y);
    // And back: the world that draws the card this way.
    const again = worldLayer(layer, at);
    for (const side of ['x', 'y', 'k'] as const) expect(again[side]).toBeCloseTo(camera[side]);
  }
});

test('an edition of a series is one tile, whatever each of its questions waits for', () => {
  const series = { key: 'site', edition: '1', title: 'Start page' };
  const all = [
    decision(1, { series }, { state: 'clarifying' }),
    decision(2, { series }),
    decision(3, { series }),
    decision(4),
  ];
  const now = Date.parse('2027-01-02T08:00:00.000Z');
  const tiles = tilesOf({
    lists: lists(all, now),
    sheets: [],
    canvas: undefined,
    placeOf: () => undefined,
    now,
  });
  expect(tiles.map(({ id, open, waiting }) => [id, open, waiting])).toEqual([
    ['site#1', decisionId(2), 2],
    [decisionId(4), decisionId(4), 1],
  ]);
});

test('a tile says until when, what is recommended or why it only lies there', () => {
  const now = Date.parse('2027-01-02T08:00:00.000Z');
  const all = [
    decision(1, { deadline: '2027-01-01T08:00:00.000Z' }),
    decision(2, { deadline: '2027-02-01T08:00:00.000Z' }),
    decision(3, { recommended: 'B' }),
    decision(4),
    decision(5, {}, { state: 'clarifying' }),
    decision(
      6,
      {},
      { answer: { seq: 1, kind: 'later' }, snoozed_until: '2027-03-01T08:00:00.000Z' },
    ),
  ];
  const sheet = { id: 'doc_1', title: 'Briefing', created_at: '2027-01-02T07:00:00.000Z' };
  const view = { class: 'desk', x: 32, y: 18, shelved: false };
  const shelved = { ...view, shelved: true };
  const tiles = tilesOf({
    lists: lists(all, now),
    sheets: [sheet as never],
    canvas: {
      seq: 1,
      items: [
        { ref: decisionId(3), number: 3, views: [view] },
        { ref: decisionId(4), number: 4, views: [shelved] },
      ] as never,
    },
    placeOf: () => ({ area: 'Private', topic: 'Roof' }),
    now,
  });
  const of = (id: string) => tiles.find((one) => one.id === id)!;
  expect(of(decisionId(1)).note).toStartWith('Overdue since');
  expect(of(decisionId(1)).late).toBe(true);
  expect(of(decisionId(2)).note).toStartWith('Due ');
  expect(of(decisionId(3))).toMatchObject({
    note: 'Recommended: B Second',
    item: 3,
    place: { x: 32, y: 18 },
    area: 'Private',
  });
  expect(of(decisionId(4)).place).toBeUndefined();
  expect([of(decisionId(5)).note, of(decisionId(5)).waiting]).toEqual(['You asked back', 0]);
  expect([of(decisionId(6)).note, of(decisionId(6)).waiting]).toEqual(['Later', 0]);
  expect(of('doc_1')).toMatchObject({ note: 'To read', waiting: 1, title: 'Briefing' });
});

test('a series stays in the lane where the canvas has it, whatever its next question names', () => {
  const series = { key: 'site', edition: '1' };
  const now = Date.parse('2027-01-02T08:00:00.000Z');
  const item = { ref: 'site#1', number: 1, area: 'Business', topic: 'Start page', views: [] };
  const [tile] = tilesOf({
    lists: lists([decision(2, { series })], now),
    sheets: [],
    canvas: { seq: 1, items: [item as never] },
    placeOf: () => ({ area: undefined, topic: '' }),
    now,
  });
  expect([tile!.area, tile!.topic]).toEqual(['Business', 'Start page']);
});
