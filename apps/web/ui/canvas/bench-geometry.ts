/** The workbench as numbers: its surface, how a window is drawn on it and where a drag leads. */
import type { CanvasCommand } from '@ovh/core/contracts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export type Zone = NonNullable<CanvasCommand['zone']>;

/** The surface of the server: one screen, drawn as large as the stage is. */
export const surface = { w: 9600, h: 5400 } as const;

/** The smallest window that the server keeps. */
export const least = { w: 1200, h: 800 } as const;

/** The size that a window takes where something is dropped onto the surface. */
export const dropped = { w: 2800, h: 3600 } as const;

/** Between two windows that touch on the surface, and between a window and the edge. */
const gap = 12;

const within = (value: number, low: number, high: number) =>
  Math.min(Math.max(Math.round(value), low), high);

/** Where the stage draws a window, as a part of the surface, so that it follows every size. */
export function placeStyle({ x, y, w, h }: Rect) {
  const across = (value: number) => `${(value / surface.w) * 100}%`;
  const down = (value: number) => `${(value / surface.h) * 100}%`;
  const inset = (part: string) => `calc(${part} + ${gap / 2}px)`;
  const less = (part: string) => `calc(${part} - ${gap}px)`;
  return {
    left: inset(across(x)),
    top: inset(down(y)),
    width: less(across(w)),
    height: less(down(h)),
  };
}

export const movedBy = (rect: Rect, dx: number, dy: number): Rect => ({
  ...rect,
  x: within(rect.x + dx, 0, surface.w - rect.w),
  y: within(rect.y + dy, 0, surface.h - rect.h),
});

export const resizedBy = (rect: Rect, dx: number, dy: number): Rect => ({
  ...rect,
  w: within(rect.w + dx, least.w, surface.w - rect.x),
  h: within(rect.h + dy, least.h, surface.h - rect.y),
});

/** How near to a side, in pixels, the pointer asks for a part of the surface. */
const margin = 28;

/** The side or corner that the pointer is pressed against: a half, a quarter or everything. */
export function zoneAt({ x, y }: Point, { w, h }: { w: number; h: number }): Zone | undefined {
  const left = x < margin;
  const right = x > w - margin;
  if (left || right) {
    const side = left ? 'left' : 'right';
    if (y < h / 4) return `top_${side}`;
    return y > (h * 3) / 4 ? `bottom_${side}` : side;
  }
  return y < margin ? 'all' : undefined;
}

const half = { w: surface.w / 2, h: surface.h / 2 };

/** The rects of the zones that a drag can name, as the server fills them. */
export const zoneRects: Partial<Record<Zone, Rect>> = {
  left: { x: 0, y: 0, w: half.w, h: surface.h },
  right: { x: half.w, y: 0, w: half.w, h: surface.h },
  top_left: { x: 0, y: 0, ...half },
  top_right: { x: half.w, y: 0, ...half },
  bottom_left: { x: 0, y: half.h, ...half },
  bottom_right: { x: half.w, y: half.h, ...half },
  all: { x: 0, y: 0, ...surface },
};

export const fillsAll = ({ x, y, w, h }: Rect): boolean =>
  x === 0 && y === 0 && w === surface.w && h === surface.h;

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Whether a window in front of this one lies over part of it. */
export const covered = (
  own: { rect: Rect; z: number },
  others: readonly { rect: Rect; z: number }[],
): boolean => others.some((other) => other.z > own.z && overlaps(own.rect, other.rect));

/** Where something that is dropped at a point of the surface lies: its head under the pointer. */
export const droppedAt = ({ x, y }: Point): Point => ({
  x: within(x - dropped.w / 2, 0, surface.w - dropped.w),
  y: within(y - 150, 0, surface.h - dropped.h),
});
