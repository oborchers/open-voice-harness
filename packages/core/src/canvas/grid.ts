/**
 * The desk grid: places and sizes are whole cells, without the gap that the screen draws. The rows
 * are those of one screen page. A field of a topic grows downward past them.
 */
export const columns = 96;
export const rows = 54;
export const minWidth = 12;
export const minHeight = 8;
/** A window that takes the height of its content stops here and scrolls. */
export const maxFitHeight = Math.floor(rows * 0.92);
/** Rows that the head of a window takes. A window laid in front of another leaves them free. */
export const headRows = 2;

export interface Size {
  w: number;
  h: number;
}
export interface Rect extends Size {
  x: number;
  y: number;
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(Math.round(value), low), high);
}

/** The place of a rect inside a field of this height, moved only as far as needed. */
export function inside({ x, y, w, h }: Rect, height = Infinity): Rect {
  return { x: clamp(x, 0, columns - w), y: clamp(y, 0, Math.max(0, height - h)), w, h };
}

const third = (value: number, whole: number) => Math.min(2, Math.floor((value * 3) / whole));

/** Where a window stands, in words for a model: "top left", "center", "bottom". */
export function whereOf({ x, y, w, h }: Rect): string {
  const vertical = ['top', '', 'bottom'][third(y + h / 2, rows)]!;
  const horizontal = ['left', '', 'right'][third(x + w / 2, columns)]!;
  return [vertical, horizontal].filter(Boolean).join(' ') || 'center';
}

export function sizeOf({ w, h }: Size): 'small' | 'medium' | 'large' {
  const share = (w * h) / (columns * rows);
  if (share < 1 / 8) return 'small';
  return share < 1 / 3 ? 'medium' : 'large';
}
