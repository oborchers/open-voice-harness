/** The canvas seen from afar: rides, the part walked through from there and the undo. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { CanvasItem, Decision, FolderEvent } from '@ovh/core/contracts';
import { decision, decisionId } from './web-canvas-fixtures';
import { fakes, type Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
async function close() {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  unmount = () => {};
  document.body.innerHTML = '';
}
afterEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  await close();
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(() => Bun.sleep(1));
}

const item = (n: number, x: number, extra: Partial<CanvasItem> = {}): CanvasItem => ({
  id: `itm_${String(n).padStart(26, '0')}` as CanvasItem['id'],
  number: n,
  ref: decisionId(n),
  kind: 'decision',
  title: `Question ${n}?`,
  on_canvas: false,
  pinned: false,
  views: [{ class: 'desk', x, y: 0, w: 32, h: 18, z: 0, shelved: false, folded: false, zoom: 100 }],
  ...extra,
});

const waiting: Decision[] = [
  decision(1, { area: 'Business', topic: 'Fair' }),
  decision(2, { area: 'Private', topic: 'Roof' }),
  decision(3, { area: 'Private', topic: 'Roof' }),
  decision(4, { area: 'Private', topic: 'Garden' }),
];

async function render(decisions = waiting): Promise<Fakes> {
  await close();
  const value = fakes([]);
  value.canvasPreview = true;
  value.decisions = decisions;
  value.canvasItems = [item(1, 0), item(2, 0), item(3, 32), item(4, 0)];
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  return value;
}

const label = (element: Element) =>
  element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
const buttons = () => [...document.querySelectorAll('button')];
const text = () => document.body.textContent ?? '';
function button(name: string): HTMLButtonElement {
  const found =
    buttons().find((one) => label(one) === name) ??
    buttons().find((one) => label(one).startsWith(name));
  if (!found) throw new Error(`No button ${name} in ${text()}`);
  return found;
}
async function click(name: string | HTMLElement) {
  const control = typeof name === 'string' ? button(name) : name;
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
  await settle();
}
const view = () => document.querySelector('[role="group"][aria-label="View"]')!;
const distance = (name: string) =>
  [...view().querySelectorAll('button')].find((one) => one.textContent === name)!;
/** A line of the sidebar, which says how far the overview looks. */
const sidebar = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('nav[aria-label="Overview"] button')].find(
    (one) => one.querySelector('span')?.textContent === name,
  )!;
const far = () => document.querySelector<HTMLElement>('[aria-label="Fields"]')!;
const cardLayer = () => document.querySelector<HTMLElement>('[data-stage] > .ride')!;
const tile = (n: number) => far().querySelector<HTMLElement>(`[data-tile="${decisionId(n)}"]`)!;
const windowOf = (one: HTMLElement) => one.parentElement!;
function places(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const one of far().querySelectorAll<HTMLElement>('[data-tile]'))
    found[one.dataset['tile']!] = `${windowOf(one).style.left} ${windowOf(one).style.top}`;
  return found;
}
const title = () => document.querySelector('h2[tabindex]')?.textContent;
async function press(key: string, target: Element = document.body, extra = { metaKey: true }) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...extra }));
    await Promise.resolve();
  });
  await settle();
}

/** happy-dom lays nothing out, so the stage gets the size of a desktop screen. */
const measured = { clientWidth: 1200, clientHeight: 740 };
beforeAll(() => {
  for (const [name, size] of Object.entries(measured))
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset['stage'] === undefined ? 0 : size;
      },
    });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: () => {},
  });
});

async function send(target: Element, event: Event) {
  await act(async () => {
    target.dispatchEvent(event);
    await Promise.resolve();
  });
  await settle();
}

const pointer = (type: string, at: { x: number; y: number }) =>
  new PointerEvent(type, { bubbles: true, button: 0, clientX: at.x, clientY: at.y, pointerId: 1 });

const centre = (n: number) => {
  const { left, top, width, height } = windowOf(tile(n)).style;
  return {
    x: Number.parseFloat(left) + Number.parseFloat(width) / 2,
    y: Number.parseFloat(top) + Number.parseFloat(height) / 2,
  };
};

/** Takes a window up and lets it go where another one lies. */
async function drag(n: number, onto: number, release = true) {
  const [from, to] = [centre(n), centre(onto)];
  await send(tile(n), pointer('pointerdown', from));
  await send(tile(n), pointer('pointermove', to));
  if (release) await send(tile(n), pointer('pointerup', to));
}

const width = (n: number) => Number.parseFloat(windowOf(tile(n)).style.width);

test('each look gives what it is about more room and puts the rest beside the stage', async () => {
  await render();
  await click(distance('Overview'));
  const all = width(2);
  expect(far().querySelectorAll('[data-gone]')).toHaveLength(0);
  await click(sidebar('Business'));
  expect(width(1)).toBeGreaterThan(all);
  expect(far().querySelectorAll('[data-gone]')).toHaveLength(3);
  await click(sidebar('Fair'));
  expect(far().dataset['field']).toBe('topic');
  expect(windowOf(tile(2)).dataset['gone']).toBeDefined();
  await click(distance('Card'));
  expect(far().inert).toBe(true);
});

test('a window dragged onto another of its topic trades with it, by one command', async () => {
  const value = await render();
  await click(distance('Overview'));
  const before = places();
  const held = places();
  // The fake keeps what it is asked, and here also does it.
  const asked = value.ports.api.canvasCommand.bind(value.ports.api);
  value.ports.api.canvasCommand = (command) => {
    const [first, second] = value.canvasItems.filter((one) => command.items!.includes(one.number!));
    [first!.views, second!.views] = [second!.views, first!.views];
    return asked(command);
  };
  await drag(2, 3);
  expect(value.commands).toMatchObject([{ action: 'swap', items: [2, 3] }]);
  // The two windows are seen to have traded their places.
  expect(places()[decisionId(2)]).toBe(held[decisionId(3)]);
  expect(places()[decisionId(3)]).toBe(held[decisionId(2)]);
  // The click that ends a drag opens nothing.
  await click(tile(2));
  expect(far().dataset['field']).toBeUndefined();
  expect(before).not.toEqual({});
});

test('a lost answer to a swap is asked for once more', async () => {
  const value = await render();
  const asked: string[] = [];
  value.ports.api.canvasCommand = (command) => {
    asked.push(`${command.action} ${command.request_id}`);
    return Promise.reject(new Error('offline'));
  };
  await click(distance('Overview'));
  await drag(3, 2);
  expect(asked).toHaveLength(2);
  expect(asked[0]).toStartWith('swap ');
  expect(asked[1]).toBe(asked[0]);
});

test('Escape puts a dragged window back, and nothing is sent', async () => {
  const value = await render();
  await click(distance('Overview'));
  const before = places();
  await drag(2, 3, false);
  expect(places()).not.toEqual(before);
  await press('Escape', document.body, { metaKey: false });
  expect(places()).toEqual(before);
  expect(value.commands).toEqual([]);
});

const rested = () => act(() => Bun.sleep(460));
/** The wheel of happy-dom knows no modifier keys. */
const wheel = (deltaY: number, ctrlKey = true) =>
  Object.assign(new Event('wheel', { bubbles: true, cancelable: true }), { ctrlKey, deltaY });
const gesture = (type: string, scaled: number) =>
  Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale: scaled });

test('two fingers ride one distance, closer to what they are on', async () => {
  await render();
  const stage = document.querySelector('[data-stage]')!;
  const at = () => far().dataset['field'] ?? 'card';
  const pressed = () => view().querySelector('[aria-pressed="true"]')!.textContent;
  // A little turn adds up before it counts as a step.
  await send(stage, wheel(10));
  expect(pressed()).toBe('Card');
  await send(stage, gesture('gestureend', 1.05));
  expect(pressed()).toBe('Card');
  for (const [place, level] of [
    ['Workbench', 'card'],
    ['Overview', 'topic'],
    ['Overview', 'area'],
    ['Overview', 'all'],
  ]) {
    await send(stage, wheel(60));
    expect([pressed(), at()]).toEqual([place!, level!]);
    await rested();
  }
  // A scroll without Ctrl is a scroll, and the same gesture counts once.
  await send(stage, wheel(-60, false));
  expect(at()).toBe('all');
  await send(tile(1), gesture('gesturestart', 1));
  await send(tile(1), gesture('gestureend', 1.4));
  expect(at()).toBe('area');
  expect(button('Work through Business, 1')).toBeDefined();
  await send(stage, gesture('gestureend', 1.4));
  expect(at()).toBe('area');
});

test('from afar no card shows anything, and a ride loads none anew', async () => {
  const value = await render();
  expect(far().dataset['field']).toBeUndefined();
  expect(far().inert).toBe(true);
  const heading = document.querySelector('h2[tabindex]');
  expect(value.log.filter((line) => line.startsWith('shown')).at(-1)).toEndWith('true');

  await click(distance('Overview'));
  expect(far().dataset['field']).toBe('all');
  expect([far().inert, cardLayer().inert]).toEqual([false, true]);
  expect(value.log.filter((line) => line.startsWith('shown')).at(-1)).toEndWith('false');
  for (let n = 0; n < 20; n++) {
    await click(distance(n % 2 ? 'Overview' : 'Card'));
  }
  // The card is the same element all the way.
  expect(document.querySelector('h2[tabindex]')).toBe(heading);
});

test('a window names its topic, and what to choose is said and not offered', async () => {
  await render();
  await click(distance('Overview'));
  const shown = windowOf(tile(2)).textContent;
  // One sender alone is not named on every window.
  expect(shown).toContain('Roof');
  expect(shown).not.toContain(waiting[1]!.principal);
  expect(shown).toContain('A First · B Second');
  expect(windowOf(tile(2)).querySelectorAll('button')).toHaveLength(1);
  expect(button('Private · 3')).toBeDefined();
});

test('the recommended choice is named, and drawn windows are made as tall as their words', async () => {
  const held = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('win-content') ? 208 : 0;
    },
  });
  try {
    await render([decision(1, { recommended: 'B', topic: 'Fair' })]);
    await click(distance('Overview'));
    const shown = windowOf(tile(1));
    expect(shown.textContent).toContain('Recommended: B Second');
    // The words and the border, drawn 1.8 times as large as there is room for it.
    expect(shown.style.height).toBe('378px');
  } finally {
    if (held) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', held);
    else delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  }
});

test('one area is walked through from afar, and all else stays where it was', async () => {
  const value = await render();
  value.take = (id, answer) => {
    value.decisions = value.decisions.filter((one) => one.id !== id);
    return Promise.resolve({
      accepted: true,
      decision: { ...decision(1), id: id as Decision['id'], state: 'done' },
      answer,
    });
  };
  await click(distance('Overview'));
  const before = places()[decisionId(1)]!;
  await click(button('Private · 3'));
  expect(far().dataset['field']).toBe('area');
  await click('Work through Private, 3');
  expect(far().dataset['field']).toBeUndefined();
  for (const n of [2, 3, 4]) {
    expect(title()).toBe(`Question ${n}?`);
    await click('AFirst');
  }
  expect(text()).toContain('Private is done.');

  await click(distance('Overview'));
  expect(places()).toEqual({ [decisionId(1)]: before });
  // The empty area keeps its place and says that it is done.
  await click(button('Private'));
  await click([...far().querySelectorAll('button')].find((one) => one.textContent === 'Private')!);
  expect(text()).toContain('Private is done.');
  await click(button('Everything'));
  await click('Work through everything, 1');
  await click('AFirst');
  await click(distance('Overview'));
  expect(text()).toContain('Nothing is waiting for you.');
});

test('a press on a tile opens its card', async () => {
  await render();
  await click(distance('Overview'));
  await click(tile(4));
  expect(far().dataset['field']).toBeUndefined();
  expect(title()).toBe('Question 4?');
  // The switch leads back to what the sidebar has chosen, here everything.
  await click(distance('Overview'));
  expect(far().dataset['field']).toBe('all');
});

test('the overview shows what the sidebar has chosen, and everything once that is done', async () => {
  const value = await render();
  value.take = (id, answer) => {
    value.decisions = value.decisions.filter((one) => one.id !== id);
    return Promise.resolve({
      accepted: true,
      decision: { ...decision(1), id: id as Decision['id'], state: 'done' },
      answer,
    });
  };
  await click(sidebar('Business'));
  await click(distance('Overview'));
  expect(far().dataset['field']).toBe('area');
  await click(distance('Card'));
  await click('AFirst');
  expect(text()).toContain('Business is done.');
  await click(distance('Overview'));
  expect(far().dataset['field']).toBe('all');
});

test('a line of the overview rides along from afar and stays on the card close up', async () => {
  await render();
  await click('Private');
  expect(far().dataset['field']).toBeUndefined();
  await click(distance('Overview'));
  await click('Business');
  expect(far().dataset['field']).toBe('area');
  expect(button('Work through Business, 1')).toBeDefined();
});

test('Cmd Z takes back the last arrangement, only from afar and not in a field', async () => {
  const value = await render();
  await press('z');
  expect(value.commands).toEqual([]);
  await click(distance('Overview'));
  await press('z');
  expect(value.commands).toMatchObject([{ action: 'undo', by: 'user' }]);
  const input = document.body.appendChild(document.createElement('textarea'));
  input.focus();
  await press('z', input);
  expect(value.commands).toHaveLength(1);
});

test('what arrives while the user looks from afar moves no tile', async () => {
  const value = await render();
  await click(distance('Overview'));
  const before = places();
  value.decisions = [...value.decisions, decision(5, { area: 'Private', topic: 'School' })];
  value.canvasItems = [...value.canvasItems, item(5, 0)];
  await act(async () => {
    for (const type of ['decision.changed', 'canvas.changed'])
      value.events().event({ type, seq: 9, folder: '/work/inventory' } as unknown as FolderEvent);
    await Promise.resolve();
  });
  await settle();
  expect(places()).toEqual(before);
  expect(far().dataset['field']).toBe('all');
  // It counts at once and gets its window with the next ride.
  expect(button('Private · 4')).toBeDefined();
  await click(distance('Card'));
  await click(distance('Overview'));
  expect(Object.keys(places())).toHaveLength(5);
});
