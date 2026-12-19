/** Measures one line of text in the field's font; a missing canvas falls back to an estimate. */
export type Measure = (text: string) => number;

/** The width one line of the field's text takes, from the canvas when the browser has one. */
export function lineMeasure(field: HTMLElement): Measure {
  const style = field.ownerDocument.defaultView?.getComputedStyle(field);
  const font = style?.font ?? '';
  const size = Number.parseFloat(style?.fontSize ?? '') || 16;
  const context = font ? field.ownerDocument.createElement('canvas').getContext?.('2d') : null;
  if (!context) return (text) => text.length * size * 0.6;
  context.font = font;
  return (text) => context.measureText(text).width;
}

/**
 * Whether the text needs more than the narrow field between the keys. A line break or a first
 * line wider than the narrow field moves the keys under the field, so the field gets the width.
 * The test uses the narrow width in both layouts, so the layout cannot flip back and forth.
 */
export function needsFullWidth(text: string, narrow: number, measure: Measure): boolean {
  if (text.includes('\n')) return true;
  return text !== '' && narrow > 0 && measure(text) > narrow;
}

/** The width left for the field between the keys of one row, without its own padding. */
export function narrowWidth(row: HTMLElement, padding: number): number {
  const keys = [...row.querySelectorAll<HTMLElement>(':scope > [data-key]')];
  const gap =
    Number.parseFloat(row.ownerDocument.defaultView?.getComputedStyle(row).columnGap ?? '') || 0;
  const taken = keys.reduce((sum, key) => sum + key.offsetWidth + gap, 0);
  return row.clientWidth - taken - padding;
}
