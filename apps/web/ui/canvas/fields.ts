import { topicKey } from '@ovh/core/contracts';

/*
 * Where the things of the canvas lie, seen from afar: the areas side by side, and in each the
 * topics as lanes of tiles. Positions are world units of the camera, not pixels of a screen.
 * Nothing moves for an arrival: an area keeps its width, a new topic goes below the others and a
 * new area to the right. A lane only grows, and shrinks when the page is opened again.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A thing as the fields see it. */
export interface Lying {
  id: string;
  area: string | undefined;
  /** Empty without one. */
  topic: string;
  /** Its place in the field of its topic, in cells of the core. Absent until it has one. */
  place?: { x: number; y: number } | undefined;
}

export const tile = { w: 240, h: 112 };
const space = { tile: 12, head: 40, lane: 20, pad: 20, areaHead: 48, area: 40 };
/** The pitch of one slot in a lane. */
export const pitch = tile.h + space.tile;

/** The core gives three places beside each other on one screen page and three below. */
const cells = { w: 32, h: 18, across: 3 };

const slotOf = ({ x, y }: { x: number; y: number }) =>
  cells.across * Math.round(y / cells.h) + Math.min(cells.across - 1, Math.round(x / cells.w));

/** The place in the core of a slot of a lane. */
export const placeOf = (slot: number) => ({
  x: (slot % cells.across) * cells.w,
  y: Math.floor(slot / cells.across) * cells.h,
});

export const areaKey = (area: string | undefined) => (area === undefined ? '' : topicKey(area));

/** Which lane a thing lies in. */
export const laneKey = ({ area, topic }: Pick<Lying, 'area' | 'topic'>) =>
  JSON.stringify([areaKey(area), topicKey(topic)]);

interface Lane {
  key: string;
  area: string | undefined;
  topic: string;
  /** How many slots it has room for. */
  rows: number;
}

/** What is kept from one look to the next, so that nothing changes its place. */
export interface Shape {
  /** Lanes that stand beside each other in one area. */
  across: number;
  /** In the order of their first appearance, as are the lanes. */
  areas: { key: string; name: string | undefined; lanes: Lane[] }[];
}

export const empty: Shape = { across: 0, areas: [] };

/**
 * How many lanes stand beside each other in one area. It follows the kind of screen and is fixed
 * when the page is opened: a wide screen has room for more of them.
 */
export const lanesAcross = (screen: { w: number; h: number }): number =>
  screen.w / screen.h > 2 ? 3 : 2;

/** A topic with one thing says its name on the tile itself, without a heading above it. */
export const alone = ({ topic, rows }: { topic: string; rows: number }): boolean =>
  topic !== '' && rows === 1;

/**
 * The slot of each thing in its lane: the one of its place, else the next free one. Two things on
 * one place, as when an agent laid one over the other, both show.
 */
export function slots(things: readonly Lying[]): Map<string, number> {
  const taken = new Map<string, Set<number>>();
  const found = new Map<string, number>();
  const put = (thing: Lying, wanted: number) => {
    const key = laneKey(thing);
    const held = taken.get(key) ?? new Set<number>();
    taken.set(key, held);
    let slot = wanted;
    while (held.has(slot)) slot += 1;
    held.add(slot);
    found.set(thing.id, slot);
  };
  const placed = things.filter((thing) => thing.place);
  placed.sort((a, b) => slotOf(a.place!) - slotOf(b.place!));
  for (const thing of placed) put(thing, slotOf(thing.place!));
  for (const thing of things.filter((other) => !other.place)) {
    const held = taken.get(laneKey(thing));
    put(thing, held?.size ? Math.max(...held) + 1 : 0);
  }
  return found;
}

/** Whether growing a lane would change what is on screen: another below it, or its own tile. */
const fixed = (lanes: readonly Lane[], at: number, across: number) =>
  at + across < lanes.length || alone(lanes[at]!);

/**
 * The shape for these things, which keeps all that the one before held. While the user looks from
 * afar (`watched`) no lane grows that has another below it or shows one tile alone; what finds
 * no room waits for the next ride. `across` is the number of `lanesAcross` of the screen.
 */
export function arrange(
  before: Shape,
  things: readonly Lying[],
  { watched, across: wanted }: { watched: boolean; across: number },
): Shape {
  const areas = before.areas.map((area) => ({ ...area, lanes: [...area.lanes] }));
  const needed = new Map<string, number>();
  const found = slots(things);
  for (const thing of things) {
    const key = laneKey(thing);
    needed.set(key, Math.max(needed.get(key) ?? 0, found.get(thing.id)! + 1));
    let area = areas.find((one) => one.key === areaKey(thing.area));
    if (!area) {
      area = { key: areaKey(thing.area), name: thing.area, lanes: [] };
      areas.push(area);
    }
    if (!area.lanes.some((lane) => lane.key === key))
      area.lanes.push({ key, area: thing.area, topic: thing.topic, rows: 0 });
  }
  // One area alone has the width for twice as many. Looked at, the width stays as it is.
  const across = watched && before.across ? before.across : wanted * (areas.length === 1 ? 2 : 1);
  const grown = areas.map((area) => ({
    ...area,
    lanes: area.lanes.map((lane, at) => {
      const held = watched && lane.rows > 0 && fixed(area.lanes, at, across);
      return { ...lane, rows: held ? lane.rows : Math.max(lane.rows, needed.get(lane.key) ?? 0) };
    }),
  }));
  return { across, areas: grown };
}

export interface LaneBox {
  key: string;
  area: string | undefined;
  topic: string;
  rows: number;
  rect: Rect;
}

export interface AreaBox {
  key: string;
  name: string | undefined;
  rect: Rect;
  lanes: LaneBox[];
}

export interface Layout {
  size: { w: number; h: number };
  areas: AreaBox[];
  /** Where each thing lies. One that found no room yet is not in it. */
  tiles: Map<string, Rect>;
}

const laneHeight = (rows: number) => space.head + rows * pitch - space.tile;

/** One area from its left edge, as high as its highest column of lanes. */
function areaBox(area: Shape['areas'][number], across: number, left: number): AreaBox {
  const columns = Array<number>(across).fill(space.areaHead);
  const lanes = area.lanes.map((lane, at) => {
    const column = at % across;
    const rect = {
      x: left + space.pad + column * (tile.w + space.tile),
      y: columns[column]!,
      w: tile.w,
      h: laneHeight(lane.rows),
    };
    columns[column] = rect.y + rect.h + space.lane;
    return { ...lane, rect };
  });
  const width = across * (tile.w + space.tile) - space.tile + 2 * space.pad;
  const height = Math.max(...columns) - space.lane + space.pad;
  return { key: area.key, name: area.name, rect: { x: left, y: 0, w: width, h: height }, lanes };
}

/** The slot of a lane that starts nearest to this height. */
export const slotAt = (lane: Rect, y: number): number =>
  Math.round((y - lane.y - space.head) / pitch);

/** The lane that a tile lies in. */
export const laneOf = (layout: Layout, tile: Rect): LaneBox | undefined =>
  layout.areas
    .flatMap(({ lanes }) => lanes)
    .find(({ rect }) => tile.x === rect.x && tile.y >= rect.y && tile.y < rect.y + rect.h);

/** Puts the shape and its things into the world. */
export function layOut({ across, areas }: Shape, things: readonly Lying[]): Layout {
  let left = 0;
  const boxes = areas.map((area) => {
    const box = areaBox(area, across, left);
    left += box.rect.w + space.area;
    return box;
  });
  const size = {
    w: Math.max(0, left - space.area),
    h: Math.max(0, ...boxes.map((box) => box.rect.h)),
  };
  for (const box of boxes) box.rect.h = size.h;
  const lanes = new Map(boxes.flatMap((box) => box.lanes.map((lane) => [lane.key, lane] as const)));
  const found = slots(things);
  const tiles = new Map<string, Rect>();
  for (const thing of things) {
    const lane = lanes.get(laneKey(thing));
    const slot = found.get(thing.id)!;
    if (!lane || slot >= lane.rows) continue;
    const { x, y } = lane.rect;
    // A tile alone takes the room of the heading too.
    const rect = alone(lane)
      ? { x, y, w: tile.w, h: lane.rect.h }
      : { x, y: y + space.head + slot * pitch, ...tile };
    tiles.set(thing.id, rect);
  }
  return { size, areas: boxes, tiles };
}
