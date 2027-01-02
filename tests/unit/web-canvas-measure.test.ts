/** The heights of windows, read once as the engine draws them. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, expect, test } from 'bun:test';
import { measureWindows } from '../../apps/web/ui/canvas/measure';

afterAll(unregisterDom);
registerDom();

const windowOf = (id: string, shown: string, height: number) => {
  const held = document.createElement('div');
  held.innerHTML = `<div data-window><div class="win-content" style="width: 50%;">${shown}</div><button data-tile="${id}"></button></div>`;
  const found = held.firstElementChild!;
  Object.defineProperty(found.querySelector('.win-content')!, 'offsetHeight', { value: height });
  return found;
};

test('each window is read at the width it is going to have and put back', () => {
  const field = document.createElement('div');
  field.append(
    windowOf('words', '', 100),
    windowOf('picture', '<div class="win-shown"><img></div>', 120),
    windowOf('text', '<div class="win-shown"><div class="win-text"></div></div>', 140),
    windowOf('loading', '<div class="win-shown"></div>', 80),
    windowOf('undrawn', '', 0),
    windowOf('elsewhere', '', 90),
  );
  const rect = { x: 0, y: 0, w: 302, h: 100 };
  const windows = new Map(
    ['words', 'picture', 'text', 'loading', 'undrawn'].map((id) => [id, rect]),
  );
  const found = measureWindows(field, { windows, zoom: 2 } as never);
  expect([...found]).toEqual([
    ['words', { words: 102, pictured: false }],
    ['picture', { words: 122, pictured: true }],
    ['text', { words: 142, pictured: false }],
  ]);
  expect(field.dataset['measuring']).toBeUndefined();
  for (const content of field.querySelectorAll<HTMLElement>('.win-content'))
    expect(content.style.width).toBe('50%');
});
