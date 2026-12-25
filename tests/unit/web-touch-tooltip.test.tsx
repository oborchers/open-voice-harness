import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { lastInputWasTouch } = await import('../../apps/web/ui/input-modality');
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

/** The first icon button with a tooltip, taken from the real app. */
async function render() {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, fakes().ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  for (let i = 0; i < 4; i++) await act(() => Bun.sleep(1));
  return document.querySelector<HTMLButtonElement>(
    'button[aria-label][data-state]:not([aria-haspopup])',
  )!;
}

function press(pointerType: string) {
  document.dispatchEvent(new PointerEvent('pointerdown', { pointerType, bubbles: true }));
  document.dispatchEvent(new PointerEvent('pointerup', { pointerType, bubbles: true }));
}

async function focusFresh(button: HTMLButtonElement) {
  await act(async () => {
    button.blur();
    button.focus();
    await Promise.resolve();
  });
}

test('focus returned after a touch opens no tooltip, a key brings it back', async () => {
  const button = await render();
  press('touch');
  expect(lastInputWasTouch()).toBe(true);
  await focusFresh(button);
  expect(button.getAttribute('data-state')).toBe('closed');

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  expect(lastInputWasTouch()).toBe(false);
  await focusFresh(button);
  expect(button.getAttribute('data-state')).not.toBe('closed');
});

test('the pointer move that follows a touch opens no tooltip, a mouse hover does', async () => {
  const button = await render();
  const move = () =>
    act(async () => {
      button.dispatchEvent(
        new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true }),
      );
      await Bun.sleep(400);
    });
  press('touch');
  await move();
  expect(button.getAttribute('data-state')).toBe('closed');

  press('mouse');
  await move();
  expect(button.getAttribute('data-state')).not.toBe('closed');
});

test('a mouse or pen press is not a touch', () => {
  press('touch');
  press('mouse');
  expect(lastInputWasTouch()).toBe(false);
  press('pen');
  expect(lastInputWasTouch()).toBe(false);
});
