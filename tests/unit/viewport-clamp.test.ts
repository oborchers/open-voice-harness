import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerDom, unregisterDom } from './web-dom';

beforeAll(registerDom);
afterAll(unregisterDom);

// The patched viewport controller of the transcript, loaded from the installed package.
const store = join(new URL('../..', import.meta.url).pathname, 'node_modules/.bun');
const folder = readdirSync(store).find((name) => name.startsWith('@assistant-ui+store@'))!;
const file = join(
  store,
  folder,
  'node_modules/@assistant-ui/store/dist/utils/thread-viewport-auto-scroll.js',
);
const { createThreadViewportAutoScroll } = (await import(file)) as {
  createThreadViewportAutoScroll: (input: {
    getOptions: () => Record<string, boolean>;
    onAtBottomChange: (value: boolean) => void;
  }) => { attach: (element: HTMLElement) => void; dispose: () => void; isAtBottom: boolean };
};

let observers: Array<() => void> = [];
let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  observers = [];
  frames = [];
  Object.assign(globalThis, {
    ResizeObserver: class {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
    },
    MutationObserver: undefined,
    requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
    cancelAnimationFrame: () => {},
  });
});

function area(scrollHeight: number, clientHeight: number) {
  const element = document.createElement('div');
  const state = { top: 0, height: scrollHeight, client: clientHeight };
  Object.defineProperties(element, {
    scrollTop: {
      get: () => state.top,
      set: (value: number) => (state.top = value),
      configurable: true,
    },
    scrollHeight: { get: () => state.height, configurable: true },
    clientHeight: { get: () => state.client, configurable: true },
  });
  const scrolls: number[] = [];
  Object.defineProperty(element, 'scrollTo', {
    value: ({ top }: ScrollToOptions) => {
      scrolls.push(top ?? 0);
      state.top = Math.max(0, Math.min(top ?? 0, state.height - state.client));
      element.dispatchEvent(new Event('scroll'));
    },
  });
  return { element, state, scrolls };
}

test('a field that shrinks after sending keeps the history following, a pixel of rounding is no scroll-up', () => {
  // Numbers from a recorded run: the history gets 44 px taller while its content grows.
  const view = area(6676, 574);
  view.state.top = 6102;
  const controller = createThreadViewportAutoScroll({
    getOptions: () => ({ autoScroll: true, scrollToBottomOnInitialize: false }),
    onAtBottomChange: () => {},
  });
  controller.attach(view.element);
  observers[0]!();
  view.scrolls.length = 0;
  view.state.client = 618;
  view.state.height = 6762;
  view.state.top = 6057;
  view.element.dispatchEvent(new Event('scroll'));
  observers[0]!();
  for (const frame of frames.splice(0)) frame(0);
  expect(view.scrolls.at(-1)).toBe(6762);
  expect(view.state.top).toBe(6762 - 618);
  controller.dispose();
});

test('a real scroll up by a few pixels from the end still leaves the end', () => {
  const view = area(6676, 574);
  view.state.top = 6102;
  const controller = createThreadViewportAutoScroll({
    getOptions: () => ({ autoScroll: true, scrollToBottomOnInitialize: false }),
    onAtBottomChange: () => {},
  });
  controller.attach(view.element);
  observers[0]!();
  view.scrolls.length = 0;
  view.element.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }));
  view.state.top = 6050;
  view.element.dispatchEvent(new Event('scroll'));
  view.state.height = 6800;
  observers[0]!();
  for (const frame of frames.splice(0)) frame(0);
  expect(view.scrolls).toEqual([]);
  expect(controller.isAtBottom).toBe(false);
  controller.dispose();
});
