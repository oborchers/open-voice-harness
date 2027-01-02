/* The heights of windows as the engine draws them. */

import type { Layout } from './fields';

export interface Drawn {
  /** The height of its head and words, without what it shows as a picture. */
  words: number;
  /** It shows a picture, a page or a file below its words. */
  pictured: boolean;
}

/**
 * Lays the words of every window out at their own height and at the width that the window is going
 * to have, reads it and puts it back, all before the next paint. The window itself may still be on
 * its way there. A window whose content has not arrived is left out, as is one that is not drawn.
 */
export function measureWindows(field: HTMLElement, { windows, zoom }: Layout): Map<string, Drawn> {
  const found = new Map<string, Drawn>();
  field.dataset['measuring'] = '';
  for (const window of field.querySelectorAll<HTMLElement>('[data-window]:not([data-gone])')) {
    const content = window.querySelector<HTMLElement>('.win-content')!;
    const id = window.querySelector<HTMLElement>('[data-tile]')!.dataset['tile']!;
    const rect = windows.get(id);
    if (!rect) continue;
    const held = content.style.width;
    content.style.width = `${(rect.w - 2) / zoom}px`;
    const shown = content.querySelector('.win-shown');
    const words = content.offsetHeight;
    content.style.width = held;
    if (!words || (shown && !shown.firstElementChild)) continue;
    // The border of the window is not part of its content.
    found.set(id, { words: words + 2, pictured: !!shown && !content.querySelector('.win-text') });
  }
  delete field.dataset['measuring'];
  return found;
}
