/** The marked block of a change, or the whole text if nothing in it carries the mark. */
export function changedBlock(view: HTMLElement): Element {
  return view.querySelector('[data-changed]') ?? view;
}

/** Puts a block in the middle of the scrolling text. One that is higher starts at its top. */
export function bringIntoView(view: HTMLElement, block: Element): void {
  const outer = view.getBoundingClientRect();
  const inner = block.getBoundingClientRect();
  view.scrollTop += inner.top - outer.top - Math.max(0, (outer.height - inner.height) / 2);
}

/** Where the block shows inside the text, if most of what can fit there does. */
function visiblePart(view: HTMLElement, block: Element) {
  const outer = view.getBoundingClientRect();
  const inner = block.getBoundingClientRect();
  const top = Math.max(outer.top, inner.top);
  const height = Math.min(outer.bottom, inner.bottom) - top;
  if (height < Math.min(outer.height, inner.height) * 0.8) return;
  return { x: outer.left + outer.width / 2, y: top + height / 2 };
}

/**
 * Whether the block is scrolled into the text, and whether nothing lies over it there: no
 * dialog, enlarged code, drawer or full screen call.
 */
export function lookAt(view: HTMLElement, block: Element): 'away' | 'covered' | 'in sight' {
  const point = visiblePart(view, block);
  if (!point) return 'away';
  const hit = view.ownerDocument.elementFromPoint(point.x, point.y);
  return hit && view.contains(hit) ? 'in sight' : 'covered';
}
