/** The canvas seen from afar: rides, the part walked through from there and the undo. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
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
const far = () => document.querySelector<HTMLElement>('[aria-label="Fields"]')!;
const cardLayer = () => document.querySelector<HTMLElement>('[data-stage] > .ride')!;
const tile = (n: number) => far().querySelector<HTMLElement>(`[data-tile="${decisionId(n)}"]`)!;
function places(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const one of far().querySelectorAll<HTMLElement>('[data-tile]'))
    found[one.dataset['tile']!] = `${one.style.left} ${one.style.top}`;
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

test('from afar no card shows anything, and a ride loads none anew', async () => {
  const value = await render();
  expect(far().dataset['field']).toBeUndefined();
  expect(far().inert).toBe(true);
  const heading = document.querySelector('h2[tabindex]');
  expect(value.log.filter((line) => line.startsWith('shown')).at(-1)).toEndWith('true');

  await click(distance('All'));
  expect(far().dataset['field']).toBe('all');
  expect([far().inert, cardLayer().inert]).toEqual([false, true]);
  expect(value.log.filter((line) => line.startsWith('shown')).at(-1)).toEndWith('false');
  for (let n = 0; n < 20; n++) {
    await click(distance(n % 2 ? 'All' : 'Card'));
  }
  // The card is the same element all the way.
  expect(document.querySelector('h2[tabindex]')).toBe(heading);
});

test('each topic with one thing names itself, a fuller one has a heading', async () => {
  await render();
  await click(distance('All'));
  expect(tile(1).textContent).toStartWith('Fair');
  expect(tile(2).textContent).not.toContain('Roof');
  expect(button('Roof · 2')).toBeDefined();
  expect(button('Private · 3')).toBeDefined();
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
  await click(distance('All'));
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

  await click(distance('All'));
  expect(places()).toEqual({ [decisionId(1)]: before });
});

test('a press on a tile opens its card', async () => {
  await render();
  await click(distance('All'));
  await click(tile(4));
  expect(far().dataset['field']).toBeUndefined();
  expect(title()).toBe('Question 4?');
  // The switch leads back to the topic of this card.
  await click(distance('Topic'));
  expect(far().dataset['field']).toBe('topic');
});

test('a line of the overview rides along from afar and stays on the card close up', async () => {
  await render();
  await click('Private');
  expect(far().dataset['field']).toBeUndefined();
  await click(distance('All'));
  await click('Business');
  expect(far().dataset['field']).toBe('area');
  expect(button('Work through Business, 1')).toBeDefined();
});

test('Cmd Z takes back the last arrangement, only from afar and not in a field', async () => {
  const value = await render();
  await press('z');
  expect(value.commands).toEqual([]);
  await click(distance('All'));
  await press('z');
  expect(value.commands).toMatchObject([{ action: 'undo', by: 'user' }]);
  const input = document.body.appendChild(document.createElement('textarea'));
  input.focus();
  await press('z', input);
  expect(value.commands).toHaveLength(1);
});

test('what arrives while the user looks from afar moves no tile', async () => {
  const value = await render();
  await click(distance('All'));
  const before = places();
  value.decisions = [...value.decisions, decision(5, { area: 'Private', topic: 'School' })];
  value.canvasItems = [...value.canvasItems, item(5, 0)];
  await act(async () => {
    for (const type of ['decision.changed', 'canvas.changed'])
      value.events().event({ type, seq: 9, folder: '/work/inventory' } as unknown as FolderEvent);
    await Promise.resolve();
  });
  await settle();
  expect(places()).toMatchObject(before);
  expect(Object.keys(places())).toHaveLength(5);
  expect(far().dataset['field']).toBe('all');
});
