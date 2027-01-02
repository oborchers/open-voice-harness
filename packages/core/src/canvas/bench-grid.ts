/**
 * The workbench is one free surface of a screen, without topics. A unit is a hundredth of a desk
 * cell, so a window stays where it is let go.
 */
import { columns, minHeight, minWidth, rows, sizeOf, whereOf, type Rect, type Size } from './grid';
import { around } from './placement';

export const fine = 100;
export const surface: Rect = { x: 0, y: 0, w: columns * fine, h: rows * fine };
export const least: Size = { w: minWidth * fine, h: minHeight * fine };

const within = (value: number, low: number, high: number) =>
  Math.min(Math.max(Math.round(value), low), high);

/** The place of a window on the surface: at least the smallest size and moved only as far as needed. */
export function onBench({ x, y, w, h }: Rect): Rect {
  const width = within(w, least.w, surface.w);
  const height = within(h, least.h, surface.h);
  return {
    x: within(x, 0, surface.w - width),
    y: within(y, 0, surface.h - height),
    w: width,
    h: height,
  };
}

/** The places next to a window that stand on the surface as they are. */
export const besides = (next: Rect, size: Size): Rect[] =>
  around(next, size).filter((place) => {
    const kept = onBench(place);
    return kept.x === place.x && kept.y === place.y;
  });

export const keepOnBench = (view: Partial<Rect>): void =>
  void Object.assign(view, onBench(view as Rect));

const coarse = ({ x, y, w, h }: Rect): Rect => ({
  x: x / fine,
  y: y / fine,
  w: w / fine,
  h: h / fine,
});

/** Place and size in words, as for a window of the canvas. */
export const describe = (rect: Rect) => ({
  where: whereOf(coarse(rect)),
  size: sizeOf(coarse(rect)),
});
