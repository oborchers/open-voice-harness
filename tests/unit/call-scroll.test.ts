import { afterAll, beforeAll, expect, test } from 'bun:test';
import { registerDom, unregisterDom } from './web-dom';
import { browserEnv } from '../../apps/web/platform/browser';

beforeAll(registerDom);
afterAll(unregisterDom);

function touch(target: Element, type: string, x: number, y: number, fingers = 1) {
  const touches = Array.from({ length: fingers }, () => ({ clientX: x, clientY: y }));
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches });
  return target.dispatchEvent(event);
}

test('only a downward drag at the top is blocked while a call is open', () => {
  const history = document.createElement('section');
  history.style.overflowY = 'auto';
  document.body.append(history);
  const restore = browserEnv(window).preventCallOverscroll();
  try {
    expect(document.documentElement.classList.contains('call-no-overscroll')).toBe(true);
    touch(history, 'touchstart', 10, 10);
    expect(touch(history, 'touchmove', 10, 60)).toBe(false);
    expect(touch(history, 'touchmove', 10, 0)).toBe(true);
    expect(touch(history, 'touchmove', 60, 11)).toBe(true);
    expect(touch(history, 'touchmove', 10, 60, 2)).toBe(true);
    history.scrollTop = 40;
    expect(touch(history, 'touchmove', 10, 60)).toBe(true);
    touch(history, 'touchstart', 10, 10, 2);
    history.scrollTop = 0;
    expect(touch(history, 'touchmove', 10, 60)).toBe(true);
  } finally {
    restore();
    history.remove();
  }
  expect(document.documentElement.classList.contains('call-no-overscroll')).toBe(false);
  touch(document.body, 'touchstart', 10, 10);
  expect(touch(document.body, 'touchmove', 10, 60)).toBe(true);
});
