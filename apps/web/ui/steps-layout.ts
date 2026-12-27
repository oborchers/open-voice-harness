import type { StepFlow, Steps } from '@ovh/core/contracts';

/** Every arrow of the diagram once, in the order it first appears. */
export function diagramArrows({ steps }: Steps): StepFlow[] {
  return [...new Map(steps.flatMap(({ flows }) => flows).map((flow) => [flow.key, flow])).values()];
}

/** What one step shows: what is lit, what dropped out and what has appeared so far. */
export function stepState({ steps }: Steps, at: number) {
  const appeared = new Set<string>();
  const off = new Set<string>();
  const arrows = new Set<string>();
  let before = new Set<string>();
  let on = new Set<string>();
  for (const step of steps.slice(0, at + 1)) {
    before = new Set(appeared);
    on = new Set([...step.flows.flatMap(({ from, to }) => [from, to]), ...step.focus]);
    for (const id of on) off.delete(id);
    for (const id of step.off) off.add(id);
    for (const id of [...on, ...step.off]) appeared.add(id);
    for (const { key } of step.flows) arrows.add(key);
  }
  return {
    on,
    off,
    appeared,
    arrows,
    fresh: new Set([...appeared].filter((id) => !before.has(id))),
  };
}

/**
 * The nodes in rows. An arrow to a node that is read later leads downward, and a row that would
 * hold too many goes on in the next one.
 */
export function diagramRows(ids: string[], arrows: StepFlow[], perRow: number): string[][] {
  const rank = new Map<string, number>();
  for (const [index, id] of ids.entries()) {
    const above = arrows
      .filter(({ from, to }) => to === id && ids.indexOf(from) < index)
      .map(({ from }) => rank.get(from)! + 1);
    rank.set(id, Math.max(0, ...above));
  }
  const ranks = [...new Set(rank.values())].sort((a, b) => a - b);
  return ranks.flatMap((level) => {
    const row = ids.filter((id) => rank.get(id) === level);
    return Array.from({ length: Math.ceil(row.length / perRow) }, (_, part) =>
      row.slice(part * perRow, (part + 1) * perRow),
    );
  });
}

/** Where a node stands on screen. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  row: number;
  column: number;
}

export interface Arrow {
  path: string;
  /** Where its number or name goes. */
  middle: { x: number; y: number };
}

interface Frame {
  width: number;
  /** The room between two rows. */
  gap: number;
}

type Point = [number, number];

/** The distance an arrow keeps from the node it points at. */
const tip = 3;

function arrow(points: Point[], middle: number): Arrow {
  const [[ax, ay], [bx, by]] = [points[middle]!, points[middle + 1]!];
  return {
    path: points.map(([x, y], at) => `${at ? 'L' : 'M'}${x} ${y}`).join(' '),
    middle: { x: (ax + bx) / 2, y: (ay + by) / 2 },
  };
}

/** Within one row: from side to side, or below a node that stands between. */
function level(from: Box, to: Box, shift: number, gap: number): Arrow {
  const right = to.x > from.x;
  if (Math.abs(to.column - from.column) === 1) {
    const y = from.y + from.height / 2 + shift;
    const start: Point = [right ? from.x + from.width : from.x, y];
    return arrow([start, [right ? to.x - tip : to.x + to.width + tip, y]], 0);
  }
  const low = from.y + from.height + gap / 2 + shift;
  const [a, b] = [from.x + from.width / 2, to.x + to.width / 2];
  return arrow(
    [
      [a, from.y + from.height],
      [a, low],
      [b, low],
      [b, to.y + to.height + tip],
    ],
    1,
  );
}

/** Over several rows: through the gaps and along an edge, so it crosses no node. */
function around(from: Box, to: Box, frame: Frame, lane: number, shift: number): Arrow {
  const down = to.row > from.row;
  const [a, b] = [from.x + from.width / 2 + shift, to.x + to.width / 2 + shift];
  const margin = 4 + lane * 7;
  const x = a + b < frame.width ? margin : frame.width - margin;
  const start = down ? from.y + from.height : from.y;
  const end = down ? to.y - tip : to.y + to.height + tip;
  // There and back cross the gaps at heights of their own.
  const out = start + ((down ? 1 : -1) * frame.gap) / 2 + shift / 2;
  const into = (down ? to.y - frame.gap / 2 : to.y + to.height + frame.gap / 2) + shift / 2;
  return arrow(
    [
      [a, start],
      [a, out],
      [x, out],
      [x, into],
      [b, into],
      [b, end],
    ],
    2,
  );
}

/** Between two neighbouring rows: straight through the gap. */
function direct(from: Box, to: Box, shift: number): Arrow {
  const down = to.row > from.row;
  return arrow(
    [
      [from.x + from.width / 2 + shift, down ? from.y + from.height : from.y],
      [to.x + to.width / 2 + shift, down ? to.y - tip : to.y + to.height + tip],
    ],
    0,
  );
}

/** Whether an arrow runs past a whole row and needs room at the edge. */
export const skipsRows = (rows: string[][], { from, to }: StepFlow): boolean => {
  const at = (id: string) => rows.findIndex((row) => row.includes(id));
  return Math.abs(at(to) - at(from)) > 1;
};

/** The way of every arrow. An arrow and the one back run side by side. */
export function routeArrows(
  arrows: StepFlow[],
  boxes: ReadonlyMap<string, Box>,
  frame: Frame,
): Map<string, Arrow> {
  const keys = new Set(arrows.map(({ key }) => key));
  let lanes = 0;
  const routed = arrows.flatMap(({ key, from, to }): [string, Arrow][] => {
    const [a, b] = [boxes.get(from), boxes.get(to)];
    if (!a || !b) return [];
    const back = b.row < a.row || (b.row === a.row && b.column < a.column);
    const shift = keys.has(`${to}>${from}`) ? (back ? 12 : -12) : 0;
    if (a.row === b.row) return [[key, level(a, b, shift, frame.gap)]];
    if (Math.abs(a.row - b.row) === 1) return [[key, direct(a, b, shift)]];
    return [[key, around(a, b, frame, lanes++ % 3, shift)]];
  });
  return new Map(routed);
}
