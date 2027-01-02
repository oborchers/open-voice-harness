import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { Artifact, Document as Sheet, FolderEvent } from '@ovh/core/contracts';
import { decision, decisionId } from './web-canvas-fixtures';
import { fakes } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

/** This DOM lays nothing out. Every element gets a width, so that the parts can be measured. */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 100,
  });
  Element.prototype.setPointerCapture = () => {};
  // The stage is the only thing with room around the parts.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const width = this.hasAttribute('data-bench-area') ? 2000 : 100;
    return new DOMRect(0, 0, width, 100);
  };
});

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
async function run(step: () => void) {
  await act(async () => {
    step();
    await Promise.resolve();
  });
  await settle();
}
async function render(value: Fakes) {
  await close();
  document.body.innerHTML = '<div id="root"></div>';
  await run(() => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
  });
}

const label = (element: Element) =>
  element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
const buttons = () => [...document.querySelectorAll('button')];
const has = (name: string) => buttons().some((one) => label(one) === name);
function button(name: string): HTMLButtonElement {
  const found =
    buttons().find((one) => label(one) === name) ??
    buttons().find((one) => label(one).startsWith(name));
  if (!found) throw new Error(`No button ${name} in ${document.body.textContent}`);
  return found;
}
const click = (name: string) => run(() => button(name).click());
const title = () => document.querySelector('h2[tabindex]')?.textContent;
const part = (id: string) => document.querySelector<HTMLElement>(`[data-part="${id}"]`)!;
const handle = (id: string) => part(id).querySelector<HTMLElement>('[data-handle]')!;
const grip = (id: string) => part(id).querySelector<HTMLElement>('[data-grip]')!;
const at = (id: string) => [part(id).style.left, part(id).style.top, part(id).style.width];
const distance = () => document.querySelector<HTMLElement>('.world')!.dataset['distance'];
const dragged = () => document.documentElement.dataset['dragging'];

const pointer = (target: EventTarget, type: string, x: number, y: number) =>
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y }),
  );
async function press(target: HTMLElement, x: number, y: number, end?: 'pointerup') {
  await run(() => pointer(target, 'pointerdown', 0, 0));
  await run(() => pointer(target, 'pointermove', x, y));
  if (end) await run(() => pointer(target, end, x, y));
}
const escape = () =>
  run(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

const artifact = 'art_01J00000000000000000000000';
const basisSheet = 'doc_01J00000000000000000000001';
const beside = 'doc_01J00000000000000000000002';
const file = 'upl_01J00000000000000000000000';

const sheet = (id: string, title: string, extra: object = {}): Sheet =>
  ({
    id,
    title,
    text: `Text of ${title}`,
    refs: [],
    topic: 'Start page',
    sender: 'web-agent',
    created_at: '2027-01-01T08:00:00.000Z',
    updated_at: '2027-01-01T08:00:00.000Z',
    ...extra,
  }) as unknown as Sheet;

const full = () =>
  decision(1, {
    topic: 'Start page',
    context: 'Both drafts fit. '.repeat(30),
    details: [{ label: 'Cost', value: 'None' }],
    refs: [artifact, basisSheet, file, decisionId(9)],
  });

function app(decisions = [full(), decision(2)], phone = false) {
  const value = fakes(phone ? ['(max-width: 760px)'] : []);
  value.canvasPreview = true;
  value.decisions = decisions;
  value.artifacts[artifact] = {
    id: artifact,
    sessionId: 'ses_1',
    data: { title: 'Two headlines', text: 'Fresh bread' },
  } as unknown as Artifact;
  value.documents = [
    sheet(basisSheet, 'What follows', { basis: true }),
    sheet(beside, 'Notes on the page'),
  ];
  value.basisFiles[file] = {
    file_id: file,
    name: 'rooms.csv',
    media_type: 'text/csv',
  } as Fakes['basisFiles'][string];
  return value;
}

test('the parts lie where the card had them, and a drag moves only the one in the hand', async () => {
  await render(app());
  expect(distance()).toBe('card');
  expect(document.querySelector('[data-handle]')).toBeNull();
  await click('Workbench');
  expect(distance()).toBe('bench');
  for (const id of ['question', 'facts', 'context', artifact, basisSheet, file])
    expect(handle(id)).not.toBeNull();

  // A press that does not move is a click.
  await press(handle(artifact), 2, 2, 'pointerup');
  expect(part(artifact).dataset['pinned']).toBeUndefined();

  await press(handle(artifact), 50, 30);
  expect(dragged()).toBe('');
  await run(() => pointer(handle(artifact), 'pointerup', 50, 30));
  expect(dragged()).toBeUndefined();
  expect(at(artifact).slice(0, 2)).toEqual(['50px', '30px']);
  expect(at('facts').slice(0, 2)).toEqual(['0px', '0px']);

  // Escape and a pointer that the system takes both put the part back.
  await press(handle(artifact), 40, 40);
  await escape();
  expect(at(artifact).slice(0, 2)).toEqual(['50px', '30px']);
  await press(handle(artifact), 40, 40);
  await run(() => pointer(handle(artifact), 'pointercancel', 40, 40));
  expect(at(artifact).slice(0, 2)).toEqual(['50px', '30px']);
  // A key of a control takes nothing up.
  await run(() => pointer(button('Put away Facts'), 'pointerdown', 0, 0));
  expect(dragged()).toBeUndefined();

  await press(grip(artifact), 900, 600, 'pointerup');
  expect([part(artifact).style.width, part(artifact).style.height]).toEqual(['1000px', '700px']);
});

test('parts are put away, brought back, joined by a sheet and laid out anew', async () => {
  await render(app());
  await click('Workbench');
  await click('Put away Facts');
  expect(part('facts').hidden).toBe(true);
  await click('Card');
  expect(part('facts').hidden).toBe(false);
  await click('Workbench');
  await click('Bring back Facts');
  expect(part('facts').hidden).toBe(false);

  await click('Add Notes on the page');
  expect(part(beside).textContent).toContain('Text of Notes on the page');
  expect(has('Add Notes on the page')).toBe(false);
  await click('Put away Notes on the page');
  expect(has('Add Notes on the page')).toBe(true);

  await run(() => {
    document
      .querySelector('h2[tabindex]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  });
  await run(() => {
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'Reset layout')!
      .click();
  });
  expect(document.querySelector('[data-pinned]')).toBeNull();
});

test('a part that arrives later takes a free place, and an answer ends the layout', async () => {
  const value = app();
  await render(value);
  await click('Workbench');
  await press(handle(artifact), 50, 30, 'pointerup');
  value.decisions = [{ ...full(), report: 'The stand has power.' }, decision(2)];
  await run(() => {
    const event = { type: 'decision.changed', seq: 5, folder: '/work/inventory' };
    value.events().event(event as unknown as FolderEvent);
  });
  expect(part('reply').dataset['pinned']).toBe('');
  expect(at(artifact).slice(0, 2)).toEqual(['50px', '30px']);

  await click('AFirst');
  expect(title()).toBe('Question 2?');
  expect(distance()).toBe('card');
  expect(button('Card').getAttribute('aria-pressed')).toBe('true');
});

test('an approval keeps all that it covers, and stays reported as shown', async () => {
  const approval = decision(3, {
    form: 'approval',
    approval: { action: 'send this mail', text: 'Come by.' },
  });
  const value = app([approval]);
  await render(value);
  await click('Workbench');
  expect(handle('approval')).not.toBeNull();
  expect(buttons().filter((one) => label(one).startsWith('Put away'))).toEqual([]);
  expect(value.log).toContain(`shown ${decisionId(3)} 1 true`);
  expect(value.log).not.toContain(`shown ${decisionId(3)} 1 false`);
});

test('what was put away is back once the question has become an approval', async () => {
  const value = app();
  await render(value);
  await click('Workbench');
  await click('Put away Facts');
  const approval = { action: 'send this mail', text: 'Come by.' };
  const content = { ...full().content, form: 'approval' as const, approval };
  value.decisions = [{ ...full(), revision: 2, content }, decision(2)];
  await run(() => {
    const event = { type: 'decision.changed', seq: 5, folder: '/work/inventory' };
    value.events().event(event as unknown as FolderEvent);
  });
  // The card still shows the choice, so the part stays away until the new version is asked for.
  expect(part('facts').hidden).toBe(true);
  await click('Show the new version');
  expect(part('facts').hidden).toBe(false);
  expect(buttons().filter((one) => label(one).startsWith('Put away'))).toEqual([]);
  // A sheet laid beside it is not covered by the approval and can leave again.
  await click('Add Notes on the page');
  expect(has('Put away Notes on the page')).toBe(true);
});

test('a newer version takes no added sheet away before it is shown', async () => {
  const value = app();
  await render(value);
  await click('Workbench');
  await click('Add Notes on the page');
  const added = part(beside);
  // The newer version is of another topic and rests on the sheet itself.
  const content = { ...full().content, topic: 'Elsewhere', refs: [beside] };
  value.decisions = [{ ...full(), revision: 2, content }, decision(2)];
  await run(() => {
    const event = { type: 'decision.changed', seq: 5, folder: '/work/inventory' };
    value.events().event(event as unknown as FolderEvent);
  });
  expect(part(beside)).toBe(added);
  await click('Show the new version');
  expect(document.querySelectorAll(`[data-part="${beside}"]`)).toHaveLength(1);
});

test('what a call talks about waits while a part is in the hand', async () => {
  const value = app();
  await render(value);
  await click('Start call');
  await click('Workbench');
  await press(handle(artifact), 50, 30);
  await run(() => {
    const data = { action: 'focus', screen: 'call', ref: decisionId(2), reason: 'discussed' };
    const event = { type: 'canvas.present', seq: 6, folder: '/work/inventory', data };
    value.events().event(event as unknown as FolderEvent);
  });
  expect(title()).toBe('Question 1?');
  await run(() => pointer(handle(artifact), 'pointerup', 50, 30));
});

test('a press that ends before it moved leaves everything, also in a page that had the focus', async () => {
  const value = app([
    decision(1, { topic: 'Start page', context: 'Both drafts fit. '.repeat(30) }),
    decision(2),
  ]);
  value.documents = [
    sheet(beside, 'Notes on the page'),
    sheet(basisSheet, 'Loose', { topic: undefined }),
  ];
  await render(value);
  await click('Workbench');
  // A sheet without a topic is not of the same topic.
  expect(
    buttons()
      .map(label)
      .filter((name) => name.startsWith('Add ')),
  ).toEqual(['Add Notes on the page']);

  // This DOM loads no frame, so another element stands for the page that has the focus.
  const page = document.body.appendChild(document.createElement('div'));
  Object.defineProperty(page, 'tagName', { value: 'IFRAME' });
  page.tabIndex = 0;
  page.focus();
  await run(() => pointer(handle('context'), 'pointerdown', 0, 0));
  expect(document.activeElement).not.toBe(page);
  await run(() => pointer(handle('context'), 'pointercancel', 0, 0));
  await escape();
  expect(part('context').dataset['pinned']).toBeUndefined();

  // Leaving the canvas with a part in the hand lets it go.
  await press(handle('context'), 30, 30);
  await click('Conversations');
  expect(dragged()).toBeUndefined();
});

test('a phone has no workbench', async () => {
  await render(app(undefined, true));
  expect(has('Workbench')).toBe(false);
});
