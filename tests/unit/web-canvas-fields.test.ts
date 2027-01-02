/** Where things lie when they are looked at from afar: nothing moves for what arrives. */
import { expect, test } from 'bun:test';
import fc from 'fast-check';
import { cardLayer, close, still, worldLayer } from '../../apps/web/ui/canvas/camera';
import {
  aside,
  keep,
  layOut,
  type Layout,
  type Lying,
  type Rect,
} from '../../apps/web/ui/canvas/fields';
import { measured, tallness } from '../../apps/web/ui/canvas/window-size';
import { lists } from '../../apps/web/ui/canvas/model';
import { tilesOf } from '../../apps/web/ui/canvas/tiles';
import { decision, decisionId } from './web-canvas-fixtures';

const thing = (
  id: string,
  area: string | undefined,
  topic: string,
  weight = 1,
  place?: { x: number; y: number },
): Lying => ({
  id,
  area,
  topic,
  tall: () => ({ want: weight * 120, max: weight * 300 }),
  place,
});

const stage = { w: 2320, h: 900 };
const all = { level: 'all' } as const;

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w - 0.01 &&
  b.x < a.x + a.w - 0.01 &&
  a.y < b.y + b.h - 0.01 &&
  b.y < a.y + a.h - 0.01;

function assertPlaced({ windows }: Layout, things: Lying[]) {
  expect(windows.size).toBe(things.length);
  const rects = [...windows.values()];
  for (const [at, rect] of rects.entries()) {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.w).toBeLessThanOrEqual(stage.w + 0.01);
    expect(rect.y + rect.h).toBeLessThanOrEqual(stage.h + 0.01);
    for (const other of rects.slice(at + 1)) expect(overlaps(rect, other)).toBe(false);
  }
}

const things = fc.array(
  fc.record({
    area: fc.constantFrom(undefined, 'Business', 'Private', 'Club'),
    topic: fc.constantFrom('', 'Roof', 'Fair', 'News', 'Garden', 'School'),
    weight: fc.constantFrom(1, 1.6, 1.8, 2.6),
  }),
  { minLength: 1, maxLength: 40 },
);

test('every thing has a window of its own on the stage', () => {
  fc.assert(
    fc.property(things, (drawn) => {
      const lying = drawn.map(({ area, topic, weight }, n) => thing(`${n}`, area, topic, weight));
      assertPlaced(layOut(lying, stage, all), lying);
    }),
    { numRuns: 300 },
  );
});

test('the windows fill the stage to its foot, and what shows more is larger', () => {
  const lying = [
    thing('a', 'Business', 'Fair', 2.6),
    thing('b', 'Business', 'Fair'),
    thing('c', 'Business', 'Fair'),
    thing('d', 'Private', 'Roof', 2.6),
    thing('e', 'Private', 'Roof'),
    thing('f', 'Private', 'Shed', 1.6),
  ];
  const { windows } = layOut(lying, { w: 900, h: 900 }, all);
  const lowest = Math.max(...[...windows.values()].map(({ y, h }) => y + h));
  expect(lowest).toBe(880);
  expect(windows.get('a')!.h).toBeGreaterThan(windows.get('b')!.h);
});

test('one area alone, or one topic alone, takes the stage', () => {
  const lying = [
    thing('a', 'Business', 'Fair'),
    thing('b', 'Business', 'News'),
    thing('c', 'Private', 'Roof'),
  ];
  const everywhere = layOut(lying, stage, all).windows.get('a')!;
  const business = layOut(lying, stage, { level: 'area', spot: { area: 'business' } });
  expect([...business.windows.keys()]).toEqual(['a', 'b']);
  expect(business.windows.get('a')!.w).toBeGreaterThan(everywhere.w);
  const news = layOut(lying, stage, { level: 'topic', spot: { area: 'Business', topic: 'news' } });
  expect([...news.windows.keys()]).toEqual(['b']);
  expect(layOut([], stage, all).areas).toEqual([]);
});

test('the things of a topic lie together, in the order of their places', () => {
  const lying = [
    thing('late', 'Business', 'Fair', 1, { x: 0, y: 18 }),
    thing('free', 'Business', 'Fair'),
    thing('first', 'Business', 'Fair', 1, { x: 32, y: 0 }),
    thing('alone', 'Business', 'News'),
  ];
  const { windows } = layOut(lying, { w: 500, h: 900 }, all);
  const down = [...windows].sort(([, a], [, b]) => a.y - b.y).map(([id]) => id);
  expect(down).toEqual(['first', 'late', 'free', 'alone']);
});

test('once the words of a window are measured, it is not stretched', () => {
  expect(measured(200, 0)(360)).toEqual({ want: 200, max: 200 });
  expect(measured(900, 0)(360)).toEqual({ want: 640, max: 640 });
  const one = measured(200, 1)(360);
  const two = measured(200, 2)(360);
  expect(one.want).toBeGreaterThan(two.want);
  expect(one.max).toBe(one.want);
});

test('while a layout is looked at it stays as it is, and the next ride makes room', () => {
  const one = [thing('a', 'Business', 'Fair')];
  const two = [...one, thing('b', 'Private', 'Roof')];
  const first = keep(undefined, one, stage, all, false);
  expect(keep(first, two, stage, all, true)).toBe(first);
  expect(keep(first, one, stage, all, false)).toBe(first);
  // What was answered leaves its place empty.
  expect(keep(first, [], stage, all, false)).toBe(first);
  expect(keep(first, two, stage, all, false).windows.size).toBe(2);
  expect(keep(first, one, { w: 1200, h: 740 }, all, true)).not.toBe(first);
  // One made while nothing was there gives way at once.
  const empty = keep(undefined, [], stage, all, false);
  expect(keep(empty, one, stage, all, true).windows.size).toBe(1);
});

test('things that were given other places move at once, and what arrived waits', () => {
  const at = (y: number) => ({ x: 0, y });
  const one = [thing('a', 'Business', 'Fair', 1, at(0)), thing('b', 'Business', 'Fair', 1, at(18))];
  const first = keep(undefined, one, stage, all, false);
  const swapped = [
    thing('a', 'Business', 'Fair', 1, at(18)),
    thing('b', 'Business', 'Fair', 1, at(0)),
    thing('new', 'Business', 'Fair'),
  ];
  const next = keep(first, swapped, stage, all, true);
  expect(next).not.toBe(first);
  expect([...next.windows.keys()]).toEqual(['b', 'a']);
});

test('what does not belong to the part in view leaves the stage the way a camera would', () => {
  const part = { x: 20, y: 20, w: 1000, h: 860 };
  const beside = { x: 1200, y: 100, w: 400, h: 200 };
  const gone = aside(beside, part, stage);
  expect(gone.x).toBeGreaterThanOrEqual(stage.w);
  expect(gone.w).toBeGreaterThan(beside.w);
});

test('the card lies in its window, also half way through a ride', () => {
  const size = { w: 1200, h: 740 };
  const at = close({ x: 300, y: 100, w: 360, h: 250 }, size);
  const half = { x: (at.x + still.x) / 2, y: (at.y + still.y) / 2, k: (at.k + still.k) / 2 };
  for (const camera of [at, still, half]) {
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
  const sheet = {
    id: 'doc_1',
    title: 'Briefing',
    refs: [],
    created_at: '2027-01-02T07:00:00.000Z',
  };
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
    note: undefined,
    kind: 'question',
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

test('texts of a topic lie beside what waits: the newest three, the others with the topic', () => {
  const now = Date.parse('2027-01-02T08:00:00.000Z');
  const text = (n: number, extra: object = {}) => ({
    ref: `art_${n}`,
    kind: 'artifact',
    number: n,
    title: `Text ${n}`,
    area: 'Private',
    topic: 'Roof',
    views: [],
    ...extra,
  });
  const tiles = tilesOf({
    lists: lists([decision(1, { refs: ['art_2'], topic: 'Roof' })], now),
    sheets: [],
    canvas: {
      seq: 1,
      items: [1, 2, 3, 4, 5, 6].map((n) => text(n)).concat(text(7, { topic: undefined })) as never,
    },
    placeOf: () => ({ area: 'Private', topic: 'Roof' }),
    now,
  });
  const texts = tiles.filter((one) => one.kind === 'text');
  // What a question shows already and what has no topic is not shown.
  expect(texts.map((one) => [one.id, !!one.older, one.more, one.waiting])).toEqual([
    ['art_6', false, 2, 0],
    ['art_5', false, undefined, 0],
    ['art_4', false, undefined, 0],
    ['art_3', true, undefined, 0],
    ['art_1', true, undefined, 0],
  ]);
  expect(texts[0]!.basis).toEqual({ refs: ['art_6'] });
});

test('a window holds what its question has to show: references, facts or words', () => {
  const now = Date.parse('2027-01-02T08:00:00.000Z');
  const facts = [{ label: 'Price', value: '10' }];
  const approval = { action: 'Send', account: 'a', recipients: ['b'], text: 'Hello' };
  const tiles = tilesOf({
    lists: lists(
      [
        decision(1, { refs: ['upl_1'] }),
        decision(2, { details: facts }),
        decision(3, { context: 'Short.' }),
        decision(4, { form: 'approval', approval: { ...approval, details: facts } }),
        decision(5, { form: 'approval', approval }),
      ],
      now,
    ),
    sheets: [],
    canvas: undefined,
    placeOf: () => undefined,
    now,
  });
  expect(tiles.map(({ basis }) => basis)).toEqual([
    { refs: ['upl_1'], text: undefined },
    { refs: [], facts },
    { refs: [], text: 'Short.' },
    { refs: [], text: 'Hello', facts },
    { refs: [], text: 'Hello' },
  ]);
});

test('a window is as tall as what it holds, and one that shows something is taller', () => {
  const words = { question: 'Book the stand?', options: [{ label: 'Yes' }, { label: 'No' }] };
  const bare = tallness({ ...words, shown: 0 })(360);
  const one = tallness({ ...words, shown: 1 })(360);
  const two = tallness({ ...words, shown: 2 })(360);
  expect(one.want).toBeGreaterThan(two.want);
  expect(two.want).toBeGreaterThan(bare.want);
  // Words alone stretch little, a picture takes a column with room to spare.
  expect(bare.max).toBeLessThan(bare.want * 1.3);
  expect(one.max - one.want).toBeGreaterThan(150);
  const more = tallness({
    ...words,
    recommendation: 'Yes: it is cheaper.',
    facts: [1, 2],
    shown: 0,
  })(360);
  expect(more.want).toBeGreaterThan(bare.want);
  const table = '| a | b |\n| - | --- |\n| 1 | 2 |\n\nTwo words.';
  expect(tallness({ text: table, shown: 0 })(360).want).toBeGreaterThan(
    tallness({ text: 'Two words.', shown: 0 })(360).want,
  );
  expect(tallness({ shown: 1 })(360)).toEqual({ want: 130, max: 260 });
  // Of a long question only what is asked first is said large.
  const rest = ' And then a long part that explains it. '.repeat(12);
  expect(tallness({ question: `Do we book?${rest}`, shown: 0 })(360).want).toBeLessThan(
    tallness({ question: `Do we book, ${rest.replaceAll('.', ',')}`, shown: 0 })(360).want,
  );
});

test('with room to spare the windows draw what they hold larger, and the tallest are cut', () => {
  const few = [thing('a', 'Business', 'Fair'), thing('b', 'Business', 'News')];
  expect(layOut(few, stage, all).zoom).toBe(1.8);
  const many = [thing('long', 'Business', 'Fair', 8), thing('short', 'Business', 'News')];
  const { zoom, windows } = layOut(many, { w: 460, h: 900 }, all);
  expect(zoom).toBe(1);
  // The short one keeps what it asks for, the long one takes the rest.
  expect(windows.get('short')!.h).toBe(120);
  expect(windows.get('long')!.h).toBeGreaterThan(600);
});
