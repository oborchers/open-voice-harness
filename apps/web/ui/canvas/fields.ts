import { topicKey } from '@ovh/core/contracts';
import type { Tall } from './window-size';

/*
 * Where the things of the canvas lie, seen from afar: areas side by side, and in each the things
 * of its topics as windows that fill the stage. How large a window is follows what it holds. A
 * layout is made for one look and one stage and kept, so that nothing moves before the user's eyes.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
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
  /** How tall its window wants to be at a width: what it has to show. */
  tall: (width: number) => Tall;
}

/** What a look is about: everything, one area or one topic. */
export interface Focus {
  level: 'topic' | 'area' | 'all';
  spot?: { area?: string | undefined; topic?: string | undefined } | undefined;
}

export const areaKey = (area: string | undefined) => (area === undefined ? '' : topicKey(area));

/** Which topic of which area a thing belongs to. */
export const laneKey = ({ area, topic }: Pick<Lying, 'area' | 'topic'>) =>
  JSON.stringify([areaKey(area), topicKey(topic)]);

interface AreaBox {
  key: string;
  name: string | undefined;
  rect: Rect;
}

/** The heading above the windows of one topic in one column. */
export interface TopicHead {
  key: string;
  lane: string;
  area: string | undefined;
  topic: string;
  rect: Rect;
}

export interface Layout {
  focus: Focus;
  stage: Size;
  /** How much larger the windows draw what they hold. */
  zoom: number;
  areas: AreaBox[];
  heads: TopicHead[];
  /** Where each thing lies. */
  windows: Map<string, Rect>;
}

const space = { edge: 20, gap: 14, area: 28, areaHead: 40, head: 30 };
/** No window is made lower than this. */
const least = 64;
/** How wide a column of windows wants to be for each look, and how wide it gets at most. */
const column = {
  all: { want: 330, most: 620 },
  area: { want: 400, most: 760 },
  topic: { want: 500, most: 900 },
};

/** The order of the things of one topic: as their places in the core read, row by row. */
const order = ({ place }: Lying) => (place ? place.y * 1000 + place.x : Number.MAX_SAFE_INTEGER);

/** The things that a look is about. */
function inFocus<T extends Lying>(things: readonly T[], { level, spot }: Focus): T[] {
  if (level === 'all' || !spot) return [...things];
  const within = things.filter((thing) => areaKey(thing.area) === areaKey(spot.area));
  if (level === 'area') return within;
  return within.filter((thing) => topicKey(thing.topic) === topicKey(spot.topic ?? ''));
}

interface Area {
  key: string;
  name: string | undefined;
  /**
   * In the order of the topics, each topic in the order of its places. Topics with one thing come
   * first, so that no window stands below a heading that is not its own.
   */
  things: Lying[];
}

function byArea(things: readonly Lying[]): Area[] {
  const areas = new Map<string, Map<string, Lying[]>>();
  const names = new Map<string, string | undefined>();
  for (const thing of things) {
    const key = areaKey(thing.area);
    const lanes = areas.get(key) ?? new Map<string, Lying[]>();
    areas.set(key, lanes);
    if (!names.has(key)) names.set(key, thing.area);
    lanes.set(laneKey(thing), [...(lanes.get(laneKey(thing)) ?? []), thing]);
  }
  return [...areas].map(([key, lanes]) => ({
    key,
    name: names.get(key),
    things: [...lanes.values()]
      .sort((a, b) => Number(a.length > 1) - Number(b.length > 1))
      .flatMap((lane) => lane.sort((a, b) => order(a) - order(b))),
  }));
}

const sum = (values: readonly number[]) => values.reduce((all, one) => all + one, 0);

/** What things ask for together, in windows of a width. */
const wanted = (things: readonly Lying[], width: number) =>
  sum(things.map(({ tall }) => tall(width).want));

/** Shares the columns of the stage among the areas by what they hold: at least one each. */
function columnsOf(areas: readonly Area[], total: number, width: number): number[] {
  const held = areas.map((area) => wanted(area.things, width));
  const found = areas.map((area, at) =>
    Math.max(1, Math.min(area.things.length, Math.floor((total * held[at]!) / sum(held)))),
  );
  let left = total - sum(found);
  while (left > 0) {
    // The next column goes where the windows are most crowded.
    const crowded = areas
      .map((area, at) => ({ at, per: held[at]! / found[at]!, room: area.things.length }))
      .filter(({ at, room }) => found[at]! < room)
      .sort((a, b) => b.per - a.per)[0];
    if (!crowded) break;
    found[crowded.at]! += 1;
    left -= 1;
  }
  return found;
}

/** Deals the things of an area to its columns in their order, each column about as full. */
function flow(things: readonly Lying[], columns: number, width: number): Lying[][] {
  const dealt: Lying[][] = [[]];
  let rest = wanted(things, width);
  let held = 0;
  for (const [at, thing] of things.entries()) {
    const open = columns - dealt.length;
    const share = (rest + held) / (open + 1);
    const { want } = thing.tall(width);
    const full = held + want / 2 > share || things.length - at <= open;
    if (open > 0 && dealt.at(-1)!.length && full) {
      dealt.push([]);
      held = 0;
    }
    dealt.at(-1)!.push(thing);
    held += want;
    rest -= want;
  }
  return dealt;
}

/** How much larger than close by the windows of a look with room to spare say what they hold. */
const zooms = [1.8, 1.6, 1.4, 1.3, 1.2, 1.1];

/** What a thing asks for in a window of this width whose content is drawn this much larger. */
function asked({ tall }: Lying, width: number, zoom: number): Tall {
  const { want, max } = tall(width / zoom);
  return { want: want * zoom, max: max * zoom };
}

/** One column of windows before it has heights. */
interface Column {
  things: Lying[];
  x: number;
  /** The topics whose heading stands in this column. */
  headed: Set<string>;
  /** Room left above, so that all columns of an area start on one line. */
  top: number;
}

interface Plan {
  area: Area;
  box: Rect;
  width: number;
  columns: Column[];
}

/** Where the areas and their columns go, and which things each column holds. */
function plan(area: Area, count: number, box: Rect): Plan {
  const width = (box.w - space.gap * (count - 1)) / count;
  const sizes = new Map<string, number>();
  for (const thing of area.things) sizes.set(laneKey(thing), (sizes.get(laneKey(thing)) ?? 0) + 1);
  const named = new Set<string>();
  const columns = flow(area.things, count, width).map((things, at): Column => {
    // A topic with more than one thing is named once, where it begins.
    const headed = new Set(
      things.map(laneKey).filter((lane) => sizes.get(lane)! > 1 && !named.has(lane)),
    );
    for (const lane of headed) named.add(lane);
    return { things, x: box.x + at * (width + space.gap), headed, top: 0 };
  });
  return { area, box, width, columns };
}

/** The height that the windows of a column share. */
function room({ box }: Plan, { things, headed, top }: Column): number {
  const taken = space.areaHead + top + headed.size * space.head;
  return box.h - taken - space.gap * (things.length - 1);
}

/** The largest zoom at which every column still shows all that its windows hold. */
function zoomOf(plans: readonly Plan[]): number {
  const fits = (zoom: number) =>
    plans.every((one) =>
      one.columns.every(
        (column) =>
          sum(column.things.map((thing) => asked(thing, one.width, zoom).want)) <=
          room(one, column),
      ),
    );
  return zooms.find(fits) ?? 1;
}

/** The height at which the tallest windows are cut so that a column fits. */
function ceiling(wants: readonly number[], free: number): number {
  const rising = [...wants].sort((a, b) => a - b);
  let left = free;
  for (const [at, want] of rising.entries()) {
    const share = left / (rising.length - at);
    if (want > share) return share;
    left -= want;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * The heights of the windows of one column: what each wants, the tallest cut when that is too
 * much, and with room to spare grown toward what each can use.
 */
function heights(things: readonly Tall[], free: number): number[] {
  const wants = sum(things.map(({ want }) => want));
  const more = sum(things.map(({ want, max }) => max - want));
  if (wants > free) {
    const cut = ceiling(
      things.map(({ want }) => want),
      free,
    );
    return things.map(({ want }) => Math.min(want, cut));
  }
  const grown = more ? Math.min(1, (free - wants) / more) : 0;
  return things.map(({ want, max }) => Math.max(least, want + (max - want) * grown));
}

/** One column of windows from its top, with a heading where a topic with more than one begins. */
function placeColumn(layout: Layout, planned: Plan, column: Column): void {
  const { width } = planned;
  const found = heights(
    column.things.map((thing) => asked(thing, width, layout.zoom)),
    room(planned, column),
  );
  let y = planned.box.y + space.areaHead + column.top;
  for (const [at, thing] of column.things.entries()) {
    const lane = laneKey(thing);
    if (column.headed.has(lane) && !layout.heads.some((head) => head.lane === lane)) {
      const { area, topic } = thing;
      const rect = { x: column.x, y, w: width, h: space.head };
      layout.heads.push({ key: lane, lane, area, topic, rect });
      y += space.head;
    }
    layout.windows.set(thing.id, { x: column.x, y, w: width, h: found[at]! });
    y += found[at]! + space.gap;
  }
}

/** The columns of all areas side by side, in the middle of the stage. */
function plans(areas: readonly Area[], stage: Size, { level }: Focus): Plan[] {
  const { want, most } = column[level];
  const across = stage.w - 2 * space.edge - space.area * (areas.length - 1);
  const count = sum(areas.map((area) => area.things.length));
  const total = Math.max(areas.length, Math.min(count, Math.floor(across / want)));
  const columns = columnsOf(areas, total, want);
  const inner = sum(columns.map((n) => space.gap * (n - 1)));
  const width = Math.min(most, (across - inner) / sum(columns));
  const widths = columns.map((n) => n * width + space.gap * (n - 1));
  let x = (stage.w - sum(widths) - space.area * (areas.length - 1)) / 2;
  const planned = areas.map((area, at) => {
    const box = { x, y: space.edge, w: widths[at]!, h: stage.h - 2 * space.edge };
    x += box.w + space.area;
    return plan(area, columns[at]!, box);
  });
  align(planned);
  return planned;
}

/** With a heading anywhere, every column starts its windows on the line below it. */
function align(planned: readonly Plan[]): void {
  const columns = planned.flatMap((one) => one.columns);
  if (!columns.some((one) => one.headed.size)) return;
  for (const one of columns) if (!one.headed.has(laneKey(one.things[0]!))) one.top = space.head;
}

/** Fills the stage with what a look is about. */
export function layOut(things: readonly Lying[], stage: Size, focus: Focus): Layout {
  const layout: Layout = { focus, stage, zoom: 1, areas: [], heads: [], windows: new Map() };
  const areas = byArea(inFocus(things, focus));
  if (!areas.length) return layout;
  const planned = plans(areas, stage, focus);
  layout.zoom = zoomOf(planned);
  for (const one of planned) {
    layout.areas.push({ key: one.area.key, name: one.area.name, rect: one.box });
    for (const filled of one.columns) placeColumn(layout, one, filled);
  }
  return layout;
}

/**
 * Where a window of the whole world goes while one part of it fills the stage: the way it would
 * if the camera had come closer to that part, so that it leaves the stage.
 */
export function aside(rect: Rect, part: Rect, stage: Size): Rect {
  const k = Math.max(stage.w / part.w, stage.h / part.h) * 1.4;
  return {
    x: (rect.x - part.x - part.w / 2) * k + stage.w / 2,
    y: (rect.y - part.y - part.h / 2) * k + stage.h / 2,
    w: rect.w * k,
    h: rect.h * k,
  };
}

/**
 * The kept layout of a look, or a new one. It is kept while the user looks at it, and afterwards as
 * long as it was made for this stage and has a place for everything.
 */
export function keep(
  held: Layout | undefined,
  things: readonly Lying[],
  stage: Size,
  focus: Focus,
  watched: boolean,
): Layout {
  const holds =
    held &&
    held.stage.w === stage.w &&
    held.stage.h === stage.h &&
    // One without a window was made before anything was there, which it does not hold to.
    ((watched && held.windows.size > 0) ||
      inFocus(things, focus).every((thing) => held.windows.has(thing.id)));
  return holds ? held : layOut(things, stage, focus);
}
