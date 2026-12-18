import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { entry, fakes, spoken } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
afterEach(async () => {
  sessionStorage.clear();
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 4; i++) await act(() => Bun.sleep(1));
}
async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  await settle();
}
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
const jump = () => document.querySelector<HTMLButtonElement>('[aria-label="Jump to latest"]');

test('the jump button shows only while the end is out of view and a tap scrolls there', async () => {
  const app = fakes();
  await render(app);
  await push(() =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.trim() === 'Start conversation')!
      .click(),
  );
  await push(() => app.events().event(spoken(entry(1, 3, 'user', 'A first entry'))));
  const area = document.querySelector<HTMLElement>('.fade-top')!;
  const moves: unknown[] = [];
  Object.defineProperties(area, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 400 },
    scrollTo: { configurable: true, value: (options: unknown) => moves.push(options) },
  });
  const scroll = (top: number) =>
    push(() => {
      area.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
      area.scrollTop = top;
      area.dispatchEvent(new Event('scroll'));
    }).then(() => act(() => Bun.sleep(80)));

  await scroll(600);
  expect(jump()).toBeNull();
  await scroll(0);
  expect(jump()).not.toBeNull();
  await push(() => jump()!.click());
  expect(moves.length).toBeGreaterThan(0);
  await scroll(600);
  expect(jump()).toBeNull();
});
