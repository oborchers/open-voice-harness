import type { Rect } from './fields';

/** Where the world stands on the stage: moved by x and y, then drawn k times as large. */
export interface Camera {
  x: number;
  y: number;
  k: number;
}

export interface Size {
  w: number;
  h: number;
}

const margin = { w: 48, h: 32 };

const centred = (rect: Rect, stage: Size, k: number): Camera => ({
  k,
  x: (stage.w - rect.w * k) / 2 - rect.x * k,
  y: (stage.h - rect.h * k) / 2 - rect.y * k,
});

/** The whole of a part of the world on the stage, drawn at most `most` times as large. */
export function frameOn(rect: Rect, stage: Size, most: number): Camera {
  const k = Math.min((stage.w - margin.w) / rect.w, (stage.h - margin.h) / rect.h, most);
  return centred(rect, stage, k);
}

/** So close that one tile is as wide as the stage: there its card stands. */
export const close = (rect: Rect, stage: Size): Camera => centred(rect, stage, stage.w / rect.w);

/**
 * How the layer of the card is drawn while the world is seen with `far`: as it is when the
 * camera is `at` its tile, and small in that tile from afar. It is a linear function of the far
 * camera, so both layers stay on one another all through a ride, also one that turns back.
 */
export function cardLayer(far: Camera, at: Camera): Camera {
  const k = far.k / at.k;
  return { k, x: far.x - k * at.x, y: far.y - k * at.y };
}

/** The far camera that draws the card the way its layer is drawn: the reverse of `cardLayer`. */
export const worldLayer = (card: Camera, at: Camera): Camera => ({
  k: card.k * at.k,
  x: card.x + card.k * at.x,
  y: card.y + card.k * at.y,
});

export const transform = ({ x, y, k }: Camera): string => `translate(${x}px, ${y}px) scale(${k})`;
