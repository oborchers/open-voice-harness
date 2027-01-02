import { useEffect, useRef, type PointerEvent as Pressed } from 'react';

/** From this distance on, a press is a drag. Below it, a click moves nothing. */
const slop = 6;

export interface Drag {
  /** The pointer has moved far enough: what is dragged starts from where it is now. */
  start: () => void;
  /**
   * How far the pointer is from where it went down, in the pixels of the dragged element, and
   * where it is on the screen.
   */
  move: (dx: number, dy: number, at: { x: number; y: number }) => void;
  /** Escape, or the system took the pointer: back to where it started. */
  cancel: () => void;
  /** The pointer was let go after a drag. */
  drop?: () => void;
}

/** Whether the user has something in the hand. Then nothing moves by itself. */
export const dragging = (page: Document = document): boolean =>
  page.documentElement.dataset['dragging'] !== undefined;

const controls = 'button, a, input, textarea, select';

/** Follows one press on a handle until the pointer is let go. Returns the way to end it early. */
function follow(handle: HTMLElement, press: Pressed, drag: Drag): () => void {
  const page = handle.ownerDocument;
  const { clientX, clientY, pointerId } = press;
  // The handle may be drawn smaller than it is laid out.
  const scale = handle.getBoundingClientRect().width / handle.offsetWidth || 1;
  let dragging = false;
  const move = (event: PointerEvent) => {
    const dx = event.clientX - clientX;
    const dy = event.clientY - clientY;
    if (!dragging) {
      if (Math.hypot(dx, dy) < slop) return;
      dragging = true;
      // Pages in frames let the pointer through while this is set, else WebKit keeps it there.
      page.documentElement.dataset['dragging'] = '';
      drag.start();
    }
    drag.move(dx / scale, dy / scale, { x: event.clientX, y: event.clientY });
  };
  const release = () => {
    if (dragging) drag.drop?.();
    end();
  };
  const end = () => {
    page.removeEventListener('pointermove', move);
    page.removeEventListener('pointerup', release);
    page.removeEventListener('pointercancel', cancel);
    page.removeEventListener('keydown', escape, true);
    delete page.documentElement.dataset['dragging'];
  };
  const cancel = () => {
    if (dragging) drag.cancel();
    end();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !dragging) return;
    // Nothing else closes on the same key.
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  handle.setPointerCapture(pointerId);
  // On the page, so that a drag goes on while the view under the handle changes.
  page.addEventListener('pointermove', move);
  page.addEventListener('pointerup', release);
  page.addEventListener('pointercancel', cancel);
  page.addEventListener('keydown', escape, true);
  return end;
}

/** What to put on a handle so that it drags. */
export function useDrag(drag: Drag) {
  const stop = useRef<() => void>(undefined);
  useEffect(() => () => stop.current?.(), []);
  return (event: Pressed<HTMLElement>) => {
    const handle = event.currentTarget;
    const control = (event.target as Element).closest(controls);
    if (event.button !== 0 || (control && control !== handle)) return;
    // No text is selected, and what the user types in keeps the focus.
    event.preventDefault();
    // A page in a frame would keep Escape to itself.
    const focused = handle.ownerDocument.activeElement;
    if (focused?.tagName === 'IFRAME') (focused as HTMLElement).blur();
    stop.current?.();
    stop.current = follow(handle, event, drag);
  };
}
