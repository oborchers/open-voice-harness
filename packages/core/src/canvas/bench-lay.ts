/** Where windows go on the workbench. Pure geometry: nothing here moves a window by itself. */
import { surface } from './bench-grid';
import { overlaps, type Rect, type Size } from './grid';

/**
 * What a window is on the workbench: the question, a text of its own, something that it refers
 * to, or anything that was laid there beside it.
 */
export type Role = 'question' | 'text' | 'shown' | 'added';

/** The size that a window takes where there is room for it. */
export const wanted: Record<Role, Size> = {
  question: { w: 2400, h: 2800 },
  text: { w: 2400, h: 1800 },
  shown: { w: 2800, h: 3600 },
  added: { w: 2800, h: 3600 },
};

/** A text that is written in gets a calm line and room to go on. */
export const writing: Size = { w: 3800, h: 4600 };

/** The smallest free place that one more window takes. */
export const single: Size = { w: 1500, h: 1500 };

/** A question with nothing below it takes more of its column, so that its keys show. */
const alone = 3600;

/** The question with its texts, in a column on the left. */
function column(count: number, area: Rect): Rect[] {
  const head = Math.min(count > 1 ? wanted.question.h : alone, area.h);
  const rest = count > 1 ? Math.floor((area.h - head) / (count - 1)) : 0;
  return Array.from({ length: count }, (_, at) =>
    at === 0 ? { ...area, h: head } : { ...area, y: area.y + head + (at - 1) * rest, h: rest },
  );
}

/** A window narrower than this is hard to read, so further ones start a row of their own. */
const readable = 1800;

function cells(count: number, area: Rect): Rect[] {
  const across = Math.max(1, Math.min(count, Math.floor(area.w / readable)));
  const down = Math.ceil(count / across);
  const w = Math.floor(area.w / across);
  const h = Math.floor(area.h / down);
  return Array.from({ length: count }, (_, at) => ({
    x: area.x + (at % across) * w,
    y: area.y + Math.floor(at / across) * h,
    w,
    h,
  }));
}

const inColumn = (role: Role) => role === 'question' || role === 'text';

/** Lays windows over an area: the question and its texts left, everything else beside them. */
export function arrange(roles: readonly Role[], area: Rect): Rect[] {
  const left = roles.filter(inColumn).length;
  const right = roles.length - left;
  const share = Math.round(area.w * 0.25);
  // Without anything beside it the column is as wide as a text reads well.
  const width = right ? Math.min(Math.max(share, 2000), 2600, area.w / 2) : Math.min(area.w, 4800);
  const beside = { ...area, x: area.x + width, w: area.w - width };
  const stack = column(left, { ...area, w: width });
  const grid = cells(right, left ? beside : area);
  return roles.map((role) => (inColumn(role) ? stack : grid).shift()!);
}

const edges = (taken: readonly Rect[], size: 'w' | 'h') => {
  const at = size === 'w' ? 'x' : 'y';
  return {
    from: [0, ...taken.map((rect) => rect[at] + rect[size])],
    to: [surface[size], ...taken.map((rect) => rect[at])],
  };
};

const spans = (taken: readonly Rect[], size: 'w' | 'h', least: number) => {
  const { from, to } = edges(taken, size);
  return from.flatMap((start) =>
    to.filter((end) => end - start >= least).map((end) => [start, end - start] as const),
  );
};

/** The largest free rect of the surface that is at least this large. */
export function largestFree(taken: readonly Rect[], least: Size): Rect | undefined {
  let best: Rect | undefined;
  const heights = spans(taken, 'h', least.h);
  for (const [x, w] of spans(taken, 'w', least.w))
    for (const [y, h] of heights) {
      const rect = { x, y, w, h };
      if (best && w * h <= best.w * best.h) continue;
      if (!taken.some((other) => overlaps(other, rect))) best = rect;
    }
  return best;
}
