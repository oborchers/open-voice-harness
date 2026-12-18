import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { Tooltip } = await import('radix-ui');
const { IconButton } = await import('../../apps/web/ui/button');
const { lastInputWasTouch } = await import('../../apps/web/ui/input-modality');
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function render() {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = createRoot(document.getElementById('root')!);
    unmount = () => root.unmount();
    root.render(
      <Tooltip.Provider>
        <IconButton label="Full screen call">x</IconButton>
      </Tooltip.Provider>,
    );
    await Promise.resolve();
  });
  return document.querySelector<HTMLButtonElement>('[aria-label="Full screen call"]')!;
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

test('a mouse or pen press is not a touch', () => {
  press('touch');
  press('mouse');
  expect(lastInputWasTouch()).toBe(false);
  press('pen');
  expect(lastInputWasTouch()).toBe(false);
});
