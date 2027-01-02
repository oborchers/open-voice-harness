/** The workbench of the page: what the server keeps there, and the commands that change it. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type {
  Artifact,
  CanvasCommand,
  CanvasItem,
  CanvasPart,
  Document as Sheet,
  FolderEvent,
} from '@ovh/core/contracts';
import { decision, decisionId } from './web-canvas-fixtures';
import { fakes, type Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

/** The stage is 960 by 540 below a header, so that one pixel is ten units of the surface. */
const stageBox = new DOMRect(0, 100, 960, 540);
const switchBox = new DOMRect(1000, 0, 100, 40);

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 100,
  });
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.hasAttribute('data-surface') || this.hasAttribute('data-stage')) return stageBox;
    return this.hasAttribute('data-bench-switch') ? switchBox : new DOMRect(0, 0, 100, 100);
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
function button(name: string): HTMLButtonElement {
  const found =
    buttons().find((one) => label(one) === name) ??
    buttons().find((one) => label(one).startsWith(name));
  if (!found) throw new Error(`No button ${name} in ${document.body.textContent}`);
  return found;
}
const click = (name: string) => run(() => button(name).click());
const view = (name: string) =>
  run(() => {
    [...document.querySelectorAll<HTMLButtonElement>('[aria-label="View"] button')]
      .find((one) => one.textContent?.startsWith(name))!
      .click();
  });
const title = () => document.querySelector('h2[tabindex]')?.textContent;
const part = (id: string) => document.querySelector<HTMLElement>(`[data-part="${id}"]`)!;
const thing = (n: number) => document.querySelector<HTMLElement>(`[data-thing="${n}"]`)!;
const head = (box: HTMLElement) => box.querySelector<HTMLElement>('[data-handle]')!;
const grip = (box: HTMLElement) => box.querySelector<HTMLElement>('[data-grip]')!;
const stage = () => document.querySelector<HTMLElement>('[data-surface]');

const pointer = (target: EventTarget, type: string, x: number, y: number) =>
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: y }),
  );
/** Presses a handle and drags it from one point of the screen to another. */
async function drag(
  handle: HTMLElement,
  [x, y]: [number, number],
  [toX, toY]: [number, number],
  end: 'pointerup' | 'none' = 'pointerup',
) {
  await run(() => pointer(handle, 'pointerdown', x, y));
  await run(() => pointer(handle, 'pointermove', toX, toY));
  if (end !== 'none') await run(() => pointer(handle, end, toX, toY));
}
const key = (target: Element, name: string, extra: object = {}) =>
  run(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...extra }));
  });
const menu = (target: Element) =>
  run(() => {
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  });
const entries = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
async function choose(target: Element, name: string) {
  await menu(target);
  await run(() =>
    entries()
      .find((one) => one.textContent === name)!
      .click(),
  );
}

const art = (n: number) => `art_0000000000000000000000000${n}`;
const sheetId = 'doc_00000000000000000000000001';

const placed = (x: number, y: number, w: number, h: number, extra: object = {}) => ({
  class: 'bench' as const,
  ...{ x, y, w, h, z: 0, shelved: false, folded: false, zoom: 100 },
  ...extra,
});

const item = (
  n: number,
  ref: string,
  at: ReturnType<typeof placed>,
  extra: Partial<CanvasItem> = {},
): CanvasItem => ({
  id: `itm_0000000000000000000000000${n}` as CanvasItem['id'],
  number: n,
  ref,
  kind: ref.startsWith('dec_') ? 'decision' : ref.startsWith('doc_') ? 'document' : 'artifact',
  title: `Thing ${n}`,
  on_canvas: false,
  pinned: false,
  views: [at],
  ...extra,
});

const piece = (name: string, x: number, extra: Partial<CanvasPart> = {}): CanvasPart => ({
  part: name,
  title: name === 'facts' ? 'Facts' : name,
  ...{ x, y: 0, w: 2400, h: 2000, z: 0, away: false, folded: false, zoom: 100 },
  ...extra,
});

const first = () =>
  decision(1, { topic: 'Start page', details: [{ label: 'Cost', value: 'None' }], refs: [art(1)] });

/** The question with two parts, one that a sender laid, and a sheet beside it. */
const lying = (): CanvasItem[] => [
  item(1, decisionId(1), placed(0, 0, 2400, 2800), {
    topic: 'Start page',
    parts: [piece('facts', 2400), piece(art(1), 4800, { by: 'web-agent', zoom: 150 })],
  }),
  item(2, sheetId, placed(7200, 0, 2400, 5400, { by: 'chief-agent' }), { title: 'Notes' }),
];

function app(value = fakes([])) {
  value.canvasPreview = true;
  value.decisions = [first(), decision(2)];
  value.artifacts[art(1)] = {
    id: art(1),
    sessionId: 'ses_1',
    data: { title: 'Draft A', text: 'Fresh bread' },
  } as unknown as Artifact;
  value.documents = [
    { id: sheetId, title: 'Notes', text: 'The photo arrives.', refs: [], created_at: '2027' },
  ] as unknown as Sheet[];
  value.benchItems = lying();
  return value;
}

const sent = (value: Fakes) =>
  value.commands.map(({ request_id: _, class: screen, ...command }) => {
    expect(screen).toBe('bench');
    return command;
  });
const last = (value: Fakes) => sent(value).at(-1);
const changed = (value: Fakes, type = 'canvas.changed') =>
  run(() => value.events().event({ type, seq: 9, folder: '/work' } as unknown as FolderEvent));

test('the workbench shows what the server keeps there, each window by its share of the stage', async () => {
  const value = app();
  await render(value);
  expect(stage()).toBeNull();
  await view('Workbench');
  // The card of a fresh page takes nothing along: the workbench is as it was left.
  expect(value.commands).toEqual([]);
  expect(stage()).not.toBeNull();
  expect(title()).toBe('Question 1?');
  expect(part('question').style.left).toBe('calc(0% + 6px)');
  expect(part(art(1)).style.left).toBe('calc(50% + 6px)');
  expect(part(art(1)).textContent).toContain('Fresh bread');
  expect(part(art(1)).textContent).toContain('by web-agent');
  expect(thing(2).textContent).toContain('The photo arrives.');
  expect(thing(2).textContent).toContain('by chief-agent');
  await run(() => thing(2).querySelector<HTMLButtonElement>('.bench-by button')!.click());
  expect(last(value)).toEqual({ action: 'undo', by: 'chief-agent' });
  await view('Card');
  expect(stage()).toBeNull();
  expect(part('question').style.left).toBe('');
});

test('a card that the user went to takes its question along, and back it is the card', async () => {
  const value = app();
  await render(value);
  await click('Next');
  await view('Workbench');
  expect(last(value)).toEqual({ action: 'open', ref: decisionId(2) });
  // The server replaces the question and the page shows that one.
  await view('Card');
  expect(title()).toBe('Question 1?');
});

test('the first question for an empty workbench is the one of the card', async () => {
  const value = app();
  value.benchItems = [];
  value.onCommand = (command: CanvasCommand) => {
    if (command.action === 'open') value.benchItems = lying();
  };
  await render(value);
  await view('Workbench');
  expect(sent(value)).toEqual([{ action: 'open', ref: decisionId(1) }]);
  expect(part('question').style.left).toBe('calc(0% + 6px)');
});

test('a head moves a window, its corner resizes it and Escape puts it back', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  await drag(head(thing(2)), [800, 200], [700, 250]);
  expect(last(value)).toEqual({ action: 'move', item: 2, x: 6200, y: 0 });
  await drag(head(part(art(1))), [500, 200], [450, 300]);
  expect(last(value)).toEqual({ action: 'move', item: 1, part: art(1), x: 4300, y: 1000 });
  await drag(grip(thing(2)), [900, 600], [850, 500]);
  expect(last(value)).toEqual({ action: 'resize', item: 2, w: 1900, h: 4400 });
  const count = value.commands.length;
  await drag(head(thing(2)), [800, 200], [700, 300], 'none');
  expect(thing(2).style.left).not.toBe('calc(75% + 6px)');
  await key(document.body, 'Escape');
  expect(thing(2).style.left).toBe('calc(75% + 6px)');
  expect(value.commands).toHaveLength(count);
});

test('a side, a corner and the top fill their part, shown before the window is let go', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  const zone = () => document.querySelector<HTMLElement>('[data-zone]')?.dataset['zone'];
  const from: [number, number] = [800, 200];
  for (const [to, named] of [
    [[5, 370], 'left'],
    [[955, 370], 'right'],
    [[5, 110], 'top_left'],
    [[955, 630], 'bottom_right'],
    [[480, 110], 'all'],
  ] as const) {
    await drag(head(thing(2)), from, [...to], 'none');
    expect(zone()).toBe(named);
    await run(() => pointer(head(thing(2)), 'pointerup', to[0], to[1]));
    expect(last(value)).toEqual({ action: 'tile', item: 2, zone: named });
    expect(zone()).toBeUndefined();
  }
});

test('a double click, the menu and the arrows do what a drag does', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  const twice = () =>
    run(() => {
      head(thing(2)).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
  await twice();
  expect(last(value)).toEqual({ action: 'tile', item: 2, zone: 'all' });
  await key(head(thing(2)), 'ArrowLeft');
  expect(last(value)).toEqual({ action: 'move', item: 2, x: 7100, y: 0 });
  await key(head(thing(2)), 'ArrowUp', { shiftKey: true });
  expect(last(value)).toEqual({ action: 'resize', item: 2, w: 2400, h: 5300 });
  const count = value.commands.length;
  await key(head(thing(2)), 'ArrowLeft', { metaKey: true });
  await key(head(thing(2)), 'a');
  expect(value.commands).toHaveLength(count);
  for (const [name, command] of [
    ['Left half', { action: 'tile', item: 2, zone: 'left' }],
    ['Right half', { action: 'tile', item: 2, zone: 'right' }],
    ['Full surface', { action: 'tile', item: 2, zone: 'all' }],
    ['Bring to front', { action: 'raise', item: 2 }],
    ['Take off the workbench', { action: 'close', item: 2 }],
    ['Tidy up', { action: 'tidy' }],
    ['Undo', { action: 'undo' }],
  ] as const) {
    await choose(head(thing(2)), name);
    expect(last(value)).toEqual(command);
  }
  value.benchItems = [item(2, sheetId, placed(0, 0, 9600, 5400), { title: 'Notes' })];
  await changed(value);
  await choose(head(thing(2)), 'Restore size');
  expect(last(value)).toEqual({ action: 'tile', item: 2, restore: true });
  await twice();
  expect(last(value)).toEqual({ action: 'tile', item: 2, restore: true });
});

test('a key takes a window off, and the surface brings parts back or clears', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  await click('Take Notes off the workbench');
  expect(last(value)).toEqual({ action: 'close', item: 2 });
  const done = () =>
    [...document.querySelectorAll('[role="status"]')].find((one) =>
      one.textContent?.startsWith('Notes was taken off.'),
    );
  await run(() => done()!.querySelector('button')!.click());
  expect(last(value)).toEqual({ action: 'undo' });
  expect(done()).toBeUndefined();
  value.benchItems = [
    { ...lying()[0]!, parts: [piece('facts', 2400, { away: true, title: 'Facts' })] },
  ];
  await changed(value);
  expect(part('facts').hidden).toBe(true);
  const ground = document.querySelector('[data-ground]')!;
  await choose(ground, 'Bring back Facts');
  expect(last(value)).toEqual({ action: 'open', item: 1, part: 'facts' });
  await choose(ground, 'Clear the workbench');
  expect(last(value)).toEqual({ action: 'close', items: [1] });
  await key(document.body, 'z', { metaKey: true });
  expect(last(value)).toEqual({ action: 'undo' });
});

test('a press on a window that lies behind another brings it to the front', async () => {
  const value = app();
  value.benchItems = [
    item(2, sheetId, placed(0, 0, 4000, 4000), { title: 'Notes' }),
    item(3, art(1), placed(1000, 1000, 4000, 4000, { z: 2 }), { title: 'Draft A' }),
  ];
  await render(value);
  await view('Workbench');
  value.commands.length = 0;
  await run(() => pointer(thing(3), 'pointerdown', 10, 10));
  expect(value.commands).toEqual([]);
  await run(() => pointer(thing(2), 'pointerdown', 10, 10));
  expect(sent(value)).toEqual([{ action: 'raise', item: 2 }]);
});

test('an answered question leaves the workbench, and what was laid beside stays', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  value.benchItems = [lying()[1]!];
  await click('AFirst');
  await changed(value, 'decision.changed');
  expect(part('question')).toBeNull();
  expect(thing(2)).not.toBeNull();
  expect(stage()).not.toBeNull();
});

test('an empty workbench says so, and a lost command is asked for once more', async () => {
  const value = app();
  value.benchItems = [];
  value.decisions = [];
  await render(value);
  await view('Workbench');
  expect(document.body.textContent).toContain('The workbench is clear.');
  let calls = 0;
  const command = value.ports.api.canvasCommand.bind(value.ports.api);
  value.ports.api.canvasCommand = (given) =>
    calls++ === 0 ? Promise.reject(new Error('lost')) : command(given);
  await choose(document.querySelector('[data-ground]')!, 'Tidy up');
  expect(sent(value)).toEqual([{ action: 'tidy' }]);
  value.ports.api.canvasCommand = () => Promise.reject(new Error('refused'));
  await choose(document.querySelector('[data-ground]')!, 'Tidy up');
  expect(stage()).not.toBeNull();
});

test('a thing shows its text, its file or its sheet with files', async () => {
  const value = app();
  const upload = 'upl_00000000000000000000000001';
  value.basisFiles[upload] = {
    file_id: upload,
    name: 'lake.png',
    media_type: 'image/png',
  } as Fakes['basisFiles'][string];
  value.artifacts[art(2)] = {
    id: art(2),
    sessionId: 'ses_1',
    data: { title: 'Plan', file: { id: 'upl_x', name: 'a.mp3', mediaType: 'audio/mpeg', size: 1 } },
  } as unknown as Artifact;
  value.documents = [
    { id: sheetId, title: 'Notes', text: 'With a picture.', refs: [upload], created_at: '2027' },
  ] as unknown as Sheet[];
  value.benchItems = [
    item(2, sheetId, placed(0, 0, 3000, 4000)),
    item(3, art(2), placed(3000, 0, 3000, 4000, { zoom: 150 })),
    item(4, upload, placed(6000, 0, 3000, 4000)),
    item(5, art(9), placed(6000, 4000, 3000, 1000)),
    item(6, 'doc_00000000000000000000000009', placed(0, 4000, 3000, 1000)),
    item(7, 'upl_00000000000000000000000009', placed(3000, 4000, 3000, 1000)),
    item(8, 'inbox', placed(3000, 4000, 3000, 1000)),
  ];
  await render(value);
  await view('Workbench');
  expect(thing(2).querySelector('img')?.getAttribute('alt')).toBe('lake.png');
  expect(thing(3).querySelector('audio')).not.toBeNull();
  expect(thing(4).textContent).toContain('lake.png');
  for (const n of [5, 6, 7]) expect(thing(n).textContent).toContain('Try again');
});

test('an approval is sent only once all that it covers is in sight', async () => {
  const content = {
    form: 'approval',
    approval: { action: 'send this mail', text: 'Come by.' },
    refs: [art(1), art(2)],
  };
  const value = app();
  value.decisions = [decision(3, content)];
  const parts = (away: boolean) => [piece('approval', 2400), piece(art(1), 4800, { away })];
  const question = item(1, decisionId(3), placed(0, 0, 2400, 2800), { parts: parts(true) });
  value.benchItems = [
    question,
    item(2, art(2), placed(5000, 3000, 2000, 2000), { title: 'Second' }),
    item(3, sheetId, placed(6000, 4000, 2000, 1000, { z: 3 }), { title: 'Notes' }),
  ];
  await render(value);
  await view('Workbench');
  const shown = () => value.log.filter((line) => line.startsWith('shown ')).at(-1);
  expect(shown()).toBe(`shown ${decisionId(3)} 1 false`);
  await click('AFirst');
  expect(value.answered).toEqual([]);
  // The card holds everything in sight; the workbench is left as it was.
  expect(stage()).toBeNull();
  expect(sent(value)).toEqual([]);
  expect(shown()).toBe(`shown ${decisionId(3)} 1 true`);
  expect(document.body.textContent).toContain('This is all that your answer covers.');
  await click('AFirst');
  expect(value.answered).toHaveLength(1);
});

test('a window of the overview is added by its menu, or carried over the switch', async () => {
  const value = app();
  value.benchItems = [];
  value.decisions = [decision(1, { topic: 'Start page' }), decision(2, { topic: 'Oven' })];
  await render(value);
  await view('Overview');
  const press = (id: string) => document.querySelector<HTMLElement>(`[data-tile="${id}"]`)!;
  await choose(press(decisionId(2)), 'Add to workbench');
  expect(last(value)).toEqual({ action: 'open', ref: decisionId(2) });
  // Let go on the switch itself: it is added without leaving the overview.
  await drag(press(decisionId(1)), [200, 300], [1050, 20]);
  expect(last(value)).toEqual({ action: 'open', ref: decisionId(1) });
  expect(stage()).toBeNull();

  // Held over the switch, the workbench opens, and the place of the drop is sent.
  await drag(press(decisionId(1)), [200, 300], [1050, 20], 'none');
  expect(document.querySelector('.carried')?.textContent).toContain('Question 1?');
  await run(() => value.env.tick());
  expect(stage()).not.toBeNull();
  await run(() => pointer(press(decisionId(1)), 'pointermove', 480, 400));
  expect(document.querySelector('[data-preview]')).not.toBeNull();
  await run(() => pointer(press(decisionId(1)), 'pointerup', 480, 400));
  expect(last(value)).toEqual({ action: 'open', ref: decisionId(1), x: 3400, y: 1800 });
  expect(document.querySelector('.carried')).toBeNull();
  expect(document.body.textContent).toContain('Question 1? was added.');
});

test('Escape gives up a carried window and goes back to the overview', async () => {
  const value = app();
  await render(value);
  await view('Overview');
  const press = document.querySelector<HTMLElement>(`[data-tile="${decisionId(2)}"]`)!;
  expect(press.closest('.win')!.querySelector('[aria-label="On the workbench"]')).toBeNull();
  await drag(press, [200, 300], [1050, 20], 'none');
  await run(() => value.env.tick());
  await key(document.body, 'Escape');
  expect(document.querySelector('[aria-label="View"] [aria-pressed="true"]')?.textContent).toBe(
    'Overview',
  );
  expect(document.querySelector('.carried')).toBeNull();
  expect(value.commands.filter(({ x }) => x !== undefined)).toEqual([]);
});

test('a press that takes nothing up leaves everything, also in a page that had the focus', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  // This DOM loads no frame, so another element stands for the page that has the focus.
  const page = document.body.appendChild(document.createElement('div'));
  Object.defineProperty(page, 'tagName', { value: 'IFRAME' });
  page.tabIndex = 0;
  page.focus();
  await run(() => pointer(head(thing(2)), 'pointerdown', 800, 200));
  expect(document.activeElement).not.toBe(page);
  await run(() => pointer(head(thing(2)), 'pointercancel', 800, 200));
  await drag(head(thing(2)), [800, 200], [802, 201]);
  // A key of the head, and another pointer button, take nothing up.
  await run(() => pointer(button('Take Notes off the workbench'), 'pointerdown', 800, 200));
  await run(() => {
    head(thing(2)).dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 2, pointerId: 1 }),
    );
  });
  expect(document.documentElement.dataset['dragging']).toBeUndefined();
  expect(value.commands).toEqual([]);
  // Taken up and then lost to the system, the window goes back; leaving lets it go.
  await drag(head(thing(2)), [800, 200], [700, 300], 'none');
  await run(() => pointer(head(thing(2)), 'pointercancel', 700, 300));
  expect(thing(2).style.left).toBe('calc(75% + 6px)');
  await drag(head(thing(2)), [800, 200], [700, 300], 'none');
  await click('Conversations');
  expect(document.documentElement.dataset['dragging']).toBeUndefined();
});

test('what a call talks about comes as the card, and waits while a window is in the hand', async () => {
  const value = app();
  await render(value);
  await click('Start call');
  await view('Workbench');
  const present = (ref: string, seq: number) =>
    run(() => {
      const data = { action: 'focus', screen: 'call', ref, reason: 'discussed' };
      const event = { type: 'canvas.present', seq, folder: '/work/inventory', data };
      value.events().event(event as unknown as FolderEvent);
    });
  await drag(head(thing(2)), [800, 200], [700, 300], 'none');
  await present(decisionId(2), 6);
  expect(stage()).not.toBeNull();
  await run(() => pointer(head(thing(2)), 'pointerup', 700, 300));
  await present(decisionId(2), 7);
  expect(stage()).toBeNull();
  expect(title()).toBe('Question 2?');
});

test('a series lies there with the member whose parts the server lists', async () => {
  const series = (n: number, position: number) =>
    decision(n, { series: { key: 'site', edition: '1', position }, refs: [art(1)] });
  const value = app();
  value.decisions = [series(2, 2), series(1, 1)];
  value.benchItems = [item(1, 'site#1', placed(0, 0, 2400, 2800), { kind: 'series' })];
  await render(value);
  await view('Workbench');
  expect(title()).toBe('Question 1?');
});

test('a covered question and the file of a sheet keep an approval from being seen', async () => {
  const approval = { action: 'send this mail', text: 'Come by.' };
  const value = app();
  value.decisions = [decision(3, { form: 'approval', approval, refs: [sheetId] })];
  const upload = 'upl_00000000000000000000000001';
  const parts = [
    piece('approval', 2400),
    piece(sheetId, 4800),
    piece(upload, 7200, { away: true }),
  ];
  const question = item(1, decisionId(3), placed(0, 0, 2400, 2800), { parts });
  value.benchItems = [
    question,
    item(2, art(1), placed(0, 0, 2000, 2000, { z: 3 }), { title: 'Notes' }),
  ];
  await render(value);
  await view('Workbench');
  await click('AFirst');
  expect(value.answered).toEqual([]);
  expect(stage()).toBeNull();
});

test('a window taken up again keeps its place when an earlier command is through', async () => {
  const value = app();
  await render(value);
  await view('Workbench');
  let through = () => {};
  const command = value.ports.api.canvasCommand.bind(value.ports.api);
  value.ports.api.canvasCommand = async (given) => {
    await new Promise<void>((done) => (through = done));
    return command(given);
  };
  await drag(head(thing(2)), [800, 200], [700, 200]);
  await drag(head(thing(2)), [700, 200], [600, 200], 'none');
  const held = thing(2).style.left;
  await run(() => through());
  expect(thing(2).style.left).toBe(held);
  await key(document.body, 'Escape');
});

test('after a reload the card of a page leaves a workbench with things on it alone', async () => {
  const value = app();
  value.benchItems = [lying()[1]!];
  await render(value);
  await view('Workbench');
  expect(value.commands).toEqual([]);
});

test('what leads to another card or the list leaves the workbench', async () => {
  const value = app();
  value.decisions = [decision(1, { refs: [decisionId(2)], area: 'Home' }), decision(2)];
  value.benchItems = [
    item(1, decisionId(1), placed(0, 0, 2400, 2800), { parts: [piece(decisionId(2), 2400)] }),
  ];
  await render(value);
  await view('Workbench');
  await click('Open related question');
  expect(stage()).toBeNull();
  expect(title()).toBe('Question 2?');
  await click('Previous');
  await view('Workbench');
  await choose(document.querySelector('h2[tabindex]')!, 'Show all questions');
  expect(stage()).toBeNull();
  expect(document.querySelector('[data-list]')).not.toBeNull();
});

test('a phone has no workbench', async () => {
  const value = app(fakes(['(max-width: 760px)']));
  await render(value);
  expect(document.querySelector('[aria-label="View"]')).toBeNull();
  expect(value.log).not.toContain('bench');
});
