/** Files dropped or pasted on the canvas, sent on by hand and taken back. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { CanvasItem, CanvasSent } from '@ovh/core/contracts';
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

const upload = `upl_${'1'.padStart(26, '0')}`;
const order = `ord_${'1'.padStart(26, '0')}` as CanvasSent['order'];

const thing = (extra: Partial<CanvasItem> = {}): CanvasItem => ({
  id: `itm_${'9'.padStart(26, '0')}` as CanvasItem['id'],
  number: 9,
  ref: upload,
  kind: 'file',
  title: 'Screenshot.png',
  topic: 'Website',
  on_canvas: true,
  pinned: false,
  views: [
    { class: 'desk', x: 0, y: 0, w: 32, h: 18, z: 0, shelved: false, folded: false, zoom: 100 },
  ],
  ...extra,
});

const sentTo = (state: CanvasSent['state'], note?: string): CanvasSent => ({
  order,
  to: 'website-main',
  state,
  time: '2027-01-02T08:00:00.000Z',
  ...(note && { note }),
});

async function render({
  questions = true,
  sent,
}: { questions?: boolean; sent?: CanvasSent } = {}): Promise<Fakes> {
  await close();
  const value = fakes([]);
  value.canvasPreview = true;
  value.decisions = questions ? [decision(1, { area: 'Private', topic: 'Roof' })] : [];
  value.canvasItems = questions ? [thing(sent && { sent })] : [];
  value.recipients = [
    { name: 'website-main', area: 'Business', label: 'Website' },
    { name: 'desk-main' },
  ];
  value.basisFiles[upload] = {
    file_id: upload as never,
    name: 'Screenshot.png',
    media_type: 'image/png',
    size: 4,
    download_url: 'http://localhost/file',
    expires_at: '2027-01-02T09:00:00.000Z',
  };
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  return value;
}

const text = () => document.body.textContent ?? '';
const all = <T extends Element = HTMLElement>(selector: string) => [
  ...document.querySelectorAll<T>(selector),
];
const named = (selector: string, name: string) =>
  all(selector).find((one) =>
    (one.getAttribute('aria-label') ?? one.textContent ?? '').trim().startsWith(name),
  );
async function send(target: Element, event: Event) {
  await act(async () => {
    target.dispatchEvent(event);
    await Promise.resolve();
  });
  await settle();
}
const mouse = (type: string, button = 0) =>
  new PointerEvent(type, { bubbles: true, cancelable: true, button, pointerType: 'mouse' });
const press = (target: Element, key: string, extra: KeyboardEventInit = {}) =>
  send(target, new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
async function click(selector: string, name: string) {
  const found = named(selector, name);
  if (!found) throw new Error(`No ${name} in ${text()}`);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settle();
}
const overview = () => click('[role="group"][aria-label="View"] button', 'Overview');
const stage = () => document.querySelector('[data-stage]')!;
const tile = () => document.querySelector<HTMLElement>(`[data-tile="${upload}"]`)!;

/** A drag or paste event that carries files, which happy-dom has no constructor for. */
function carrying(type: string, field: 'dataTransfer' | 'clipboardData', files: File[]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const data = { files, types: files.length ? ['Files'] : ['text/plain'] };
  Object.defineProperty(event, field, { value: data });
  return event;
}
const png = (name: string) => new File([new Uint8Array([137, 80])], name, { type: 'image/png' });

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset['stage'] === undefined ? 0 : 1200;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset['stage'] === undefined ? 0 : 740;
    },
  });
});

test('a file dropped or pasted on the overview takes the topic in view', async () => {
  const value = await render();
  // The card takes nothing, and the drop is still held back.
  const held = carrying('drop', 'dataTransfer', [png('a.png')]);
  await send(stage(), held);
  expect(held.defaultPrevented).toBe(true);
  await overview();
  await send(stage(), carrying('dragenter', 'dataTransfer', [png('a.png')]));
  expect(text()).toContain('Drop to add to the canvas');
  await send(stage(), carrying('dragleave', 'dataTransfer', []));
  await send(stage(), carrying('dragover', 'dataTransfer', []));
  await send(stage(), carrying('drop', 'dataTransfer', []));
  await send(stage(), carrying('drop', 'dataTransfer', [png('a.png')]));
  await send(document.body, carrying('paste', 'clipboardData', [png('image.png')]));
  await send(document.body, carrying('paste', 'clipboardData', []));
  expect(value.drops.map(({ name }) => name)).toMatchObject([
    'a.png',
    expect.stringMatching(/^Pasted image .*\.png$/),
  ]);
  await click('nav[aria-label="Overview"] button', 'Roof');
  await send(stage(), carrying('drop', 'dataTransfer', [png('b.png')]));
  expect(value.drops.at(-1)).toEqual({ name: 'b.png', area: 'Private', topic: 'Roof' });
});

test('a file that could not be added is named and tried again', async () => {
  const value = await render({ questions: false });
  value.refusedDrops = 1;
  // An empty canvas has no overview, so it takes files as it is.
  await send(stage(), carrying('drop', 'dataTransfer', [png('a.png')]));
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('Couldn’t add a.png');
  await click('button', 'Try again');
  expect(value.drops.map(({ name }) => name)).toEqual(['a.png']);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test('the card of a file sends it with the words of the user and takes it back', async () => {
  const value = await render();
  await overview();
  await click('[data-tile]', 'No. 9');
  const card = () => document.querySelector('section[aria-label="File"]')!;
  expect(card().textContent).toContain('Screenshot.png');
  await send(named('button', 'Send to')!, mouse('pointerdown'));
  const items = () => all('[role="menuitem"]').map((one) => one.textContent);
  expect(items()).toEqual(['Website', 'desk-main']);
  await click('[role="menuitem"]', 'Website');
  const field = document.querySelector('[role="dialog"] textarea')!;
  expect(text()).toContain('Send No. 9 to Website');
  await press(field, 'Enter', { metaKey: true });
  expect(value.commands).toEqual([]);
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
    setter.set!.call(field, 'The heading is too small');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  await press(field, 'Enter', { metaKey: true });
  expect(value.commands).toMatchObject([
    { action: 'send', items: [9], to: 'website-main', text: 'The heading is too small' },
  ]);
  expect(document.querySelector('[role="dialog"] textarea')).toBeNull();
  await click('button', 'Back to what waits');
  expect(card()).toBeNull();
});

test('a thing that was sent says so, and a refused command says why', async () => {
  const value = await render({ sent: sentTo('sent') });
  await overview();
  expect(tile().getAttribute('aria-label')).toContain('Sent to Website');
  await send(tile(), mouse('contextmenu', 2));
  await click('[role="menuitem"]', 'Take back from Website');
  expect(value.commands).toMatchObject([{ action: 'withdraw', order }]);
  value.ports.api.canvasCommand = () => Promise.reject(new Error('Nobody is there'));
  await send(tile(), mouse('contextmenu', 2));
  const sub = named('[role="menuitem"]', 'Send to') as HTMLElement;
  await press(sub, 'ArrowRight');
  await click('[role="menuitem"]', 'desk-main');
  const field = document.querySelector('[role="dialog"] textarea')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
    setter.set!.call(field, 'Look');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  await click('[role="dialog"] button', 'Send');
  expect(document.querySelector('[role="dialog"] [role="alert"]')!.textContent).toBe(
    'Nobody is there',
  );
  await click('button', 'Cancel');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('the workbench takes a dropped file where it was let go, and sends from its window', async () => {
  const value = await render();
  value.dropped = [thing()];
  value.benchItems = [
    thing({
      views: [
        {
          class: 'bench',
          x: 100,
          y: 100,
          w: 2800,
          h: 3600,
          z: 0,
          shelved: false,
          folded: false,
          zoom: 100,
        },
      ],
    }),
  ];
  await click('[role="group"][aria-label="View"] button', 'Workbench');
  await send(stage(), carrying('drop', 'dataTransfer', [png('a.png'), png('b.png')]));
  expect(value.drops.map(({ name }) => name)).toEqual(['a.png', 'b.png']);
  const opened = value.commands.filter(({ action, ref }) => action === 'open' && ref === upload);
  expect(opened.map(({ class: screen }) => screen)).toEqual(['bench', 'bench']);
  expect(opened[0]).toHaveProperty('x');
  expect(opened[1]).not.toHaveProperty('x');
  await send(document.body, carrying('paste', 'clipboardData', [png('image.png')]));
  expect(value.commands.at(-1)).not.toHaveProperty('x');
  await send(document.querySelector('[data-thing="9"] [data-handle]')!, mouse('contextmenu', 2));
  await press(named('[role="menuitem"]', 'Send to') as HTMLElement, 'ArrowRight');
  await click('[role="menuitem"]', 'Website');
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Send No. 9 to Website');
});

test('on the workbench a thing and the question say where they went and can be sent', async () => {
  const value = await render();
  const at = { class: 'bench' as const, x: 100, y: 100, w: 2800, h: 3600, z: 0 };
  const view = { ...at, shelved: false, folded: false, zoom: 100 };
  const question = thing({
    id: `itm_${'2'.padStart(26, '0')}` as CanvasItem['id'],
    number: 2,
    ref: decisionId(1),
    kind: 'decision',
    title: 'Question 1?',
    sent: { ...sentTo('arrived'), to: 'desk-main' },
  });
  value.canvasItems = [thing({ sent: sentTo('picked_up') }), question];
  value.benchItems = [
    { ...thing({ sent: sentTo('picked_up') }), views: [view] },
    { ...question, views: [{ ...view, x: 4000 }] },
  ];
  await click('[role="group"][aria-label="View"] button', 'Workbench');
  expect(document.querySelector('[data-thing="9"]')!.textContent).toContain('Website picked it up');
  expect(text()).toContain('Arrived at desk-main');
  const head = all('[data-handle]').find((one) => one.textContent.includes('Arrived at'))!;
  await send(head, mouse('contextmenu', 2));
  await press(named('[role="menuitem"]', 'Send to') as HTMLElement, 'ArrowRight');
  await click('[role="menuitem"]', 'desk-main');
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
    'Send No. 2 to desk-main',
  );
});

test('what the recipient said shows on the card of the file, which takes nothing back', async () => {
  await render({ sent: sentTo('done', 'New draft is up') });
  await overview();
  await click('[data-tile]', 'No. 9');
  expect(document.querySelector('section[aria-label="File"] [role="status"]')!.textContent).toBe(
    'Website is done: New draft is up',
  );
  expect(named('button', 'Take back')).toBeUndefined();
  expect(decisionId(1)).toBeDefined();
});
