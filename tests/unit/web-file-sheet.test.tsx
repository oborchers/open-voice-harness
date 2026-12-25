import type { Artifact, AttachmentId, TranscriptEntry } from '@ovh/core/contracts';
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { conversationId, entry, fakes, session, snapshot } from './web-fakes';
import type { Fakes } from './web-fakes';
import { withSheets } from '../../apps/web/state/conversation-files';
import { PdfPages, pagePixels, pagesToDraw, pixelScale } from '../../apps/web/ui/pdf-pages';

registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
const { narrowQuery } = await import('../../apps/web/platform/browser');

const scope = globalThis as unknown as Record<string, unknown>;
const pdf = { pages: 3, fail: false, destroyed: 0, opened: 0 };
/** What the sheet watches: the pages in view, and the width of a page. */
let seen: ((entries: { target: Element; isIntersecting: boolean }[]) => void) | undefined;
let resized: (() => void) | undefined;
const originals: Record<string, unknown> = {};

beforeAll(() => {
  scope['fakePdf'] = pdf;
  // The viewer loads pdf.js from the asset address of the build.
  scope['OVH_ASSET_BASE'] = resolve('tests/fixtures/pdf-assets');
  const view = window as unknown as Record<string, unknown>;
  originals['IntersectionObserver'] = view['IntersectionObserver'];
  originals['ResizeObserver'] = view['ResizeObserver'];
  view['IntersectionObserver'] = class {
    constructor(callback: typeof seen) {
      seen = callback;
    }
    observe() {}
    disconnect() {}
  };
  view['ResizeObserver'] = class {
    constructor(callback: () => void) {
      resized = callback;
    }
    observe() {}
    disconnect() {}
  };
  Object.defineProperty(HTMLDivElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 300,
  });
});
afterAll(() => {
  delete scope['OVH_ASSET_BASE'];
  delete scope['fakePdf'];
  Object.assign(window, originals);
  delete (HTMLDivElement.prototype as unknown as Record<string, unknown>)['clientWidth'];
});
// Registered last, so that the window is still there when it is restored.
afterAll(unregisterDom);

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
  sessionStorage.clear();
});

async function push(work: () => void = () => {}) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  for (let i = 0; i < 5; i++) await act(() => Bun.sleep(2));
}

const id = (n: number) => `art_${String(n).padStart(26, '0')}` as Artifact['id'];
const upload = (n: number) => `upl_${String(n).padStart(26, '0')}` as AttachmentId;
function fileArtifact(n: number, name: string, mediaType: string): Artifact {
  const at = '2026-12-12T13:00:00.000Z';
  return {
    id: id(n),
    sessionId: session(1) as Artifact['sessionId'],
    state: 'open',
    data: {
      title: name,
      text: `Summary of ${name} with [a link](https://example.test/plan)`,
      file: { id: upload(n), name, mediaType, size: 5 },
      revision: 1,
      changedBy: { kind: 'client', name: 'writer' },
      updatedAt: at,
      received: { revision: 1, sender: 'writer', time: at },
    },
  };
}
const report = fileArtifact(1, 'report.pdf', 'application/pdf');
const page = fileArtifact(2, 'page.html', 'text/html');
const reference = (n: number) => `/v1/conversations/${conversationId(1)}/attachments/${upload(n)}`;

const history: TranscriptEntry[] = [
  {
    ...entry(1, 1, 'user', 'Read these'),
    attachments: [
      { kind: 'file', reference: reference(1), name: 'report.pdf' },
      {
        kind: 'file',
        reference: `ovh:deleted/${upload(9)}`,
        name: 'File deleted',
        problem: 'File deleted',
      },
    ],
  },
  {
    ...entry(1, 2, 'agent', 'A file of this conversation was deleted.'),
    toolEvent: {
      kind: 'tool_result',
      tool: 'artifact',
      state: 'completed',
      artifactDeleted: true,
      fileDeleted: true,
    },
  },
  {
    ...entry(1, 3, 'agent', ''),
    toolEvent: {
      kind: 'tool_result',
      tool: 'artifact_create',
      source: 'writer',
      state: 'completed',
      title: 'page.html',
      artifactId: page.id,
    },
  },
];

async function render(value: Fakes, shown?: Artifact) {
  value.artifacts[report.id] = report;
  value.artifacts[page.id] = page;
  value.histories[conversationId(1)] = history;
  document.body.innerHTML = '<div id="root"></div>';
  value.env.route.replace(`/c/${conversationId(1)}`);
  await push(() => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
  });
  await push(() =>
    value.events().snapshot({ ...snapshot(1), ...(shown ? { artifact: shown } : {}) }),
  );
}

const panel = () => document.querySelector('section[aria-labelledby]');
const named = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>('button, a, [role="menuitem"]')].find((element) => {
    if (element.closest('[inert]')) return false;
    const label = element.getAttribute('aria-label') ?? element.textContent.trim();
    return typeof name === 'string' ? label === name : name.test(label);
  });
const click = (name: string | RegExp) => push(() => named(name)!.click());
/** Reports which pages stand in the view. */
const scroll = (...inView: number[]) =>
  push(() =>
    seen!(
      [...document.querySelectorAll('[data-page]')].map((target) => ({
        target,
        isIntersecting: inView.includes(Number(target.getAttribute('data-page'))),
      })),
    ),
  );
const drawn = () =>
  [...document.querySelectorAll('[data-page]')]
    .filter((box) => box.querySelector('canvas'))
    .map((box) => Number(box.getAttribute('data-page')));

test('a viewer that cannot be loaded says so and loads at the next try', async () => {
  // The first test: the library is kept after it loaded once.
  const assets = scope['OVH_ASSET_BASE'];
  delete scope['OVH_ASSET_BASE'];
  const app = fakes();
  Object.assign(pdf, { pages: 1, fail: false, destroyed: 0 });
  await render(app, report);
  expect(panel()?.textContent).toContain('Couldn’t show the PDF.');
  scope['OVH_ASSET_BASE'] = assets;
  await click('Try again');
  await scroll(1);
  expect(drawn()).toEqual([1]);
});

test('a PDF is drawn near the view, counts as read once drawn and is freed on close', async () => {
  const app = fakes([narrowQuery]);
  const read: unknown[] = [];
  app.ports.api.inbox.setRead = (item, readState) => {
    read.push(item);
    return Promise.resolve({ ...item, readState } as never);
  };
  Object.assign(pdf, { pages: 6, fail: false, destroyed: 0 });
  await render(app, report);
  expect(panel()?.textContent).toContain('From writer');
  expect(named('Copy text')).toBeUndefined();
  expect(named('Undo last change')).toBeUndefined();
  expect(named('Download file')?.getAttribute('download')).toBe('report.pdf');
  expect(panel()?.textContent).toContain('Item 1 of 2');
  // Nothing was on screen yet, so nothing is read.
  expect(read).toEqual([]);

  await scroll(1);
  expect(drawn()).toEqual([1, 2]);
  expect(read).toEqual([{ id: report.id, readRevision: 1 }]);
  await scroll(5);
  expect(drawn()).toEqual([4, 5, 6]);
  await click('Zoom in');
  await scroll(5);
  await push(() => resized!());
  expect(named('Fit width')).toBeDefined();
  expect(drawn()).toEqual([4, 5, 6]);
  await click('Fit width');

  await click('Delete file');
  expect(document.body.textContent).toContain('also from the messages it came with');
  await click('Cancel');
  await click('Close file');
  expect(panel()).toBeNull();
  expect(pdf.destroyed).toBe(1);

  // Opened again, it counts as read only once a page is drawn again.
  const closed = { ...report, state: 'closed' as const };
  await push(() => app.events().snapshot({ ...snapshot(1), artifact: closed }));
  await push(() => app.events().snapshot({ ...snapshot(1), artifact: report }));
  expect(panel()).not.toBeNull();
  expect(read).toHaveLength(1);
  await scroll(1);
  expect(read).toHaveLength(2);
});

test('a sheet closed while its file is loaded opens no document', async () => {
  const app = fakes();
  const file = Promise.withResolvers<Blob>();
  app.ports.api.downloadAttachment = () => file.promise;
  Object.assign(pdf, { pages: 1, fail: false, destroyed: 0, opened: 0 });
  await render(app, report);
  await click('Close file');
  await push(() => file.resolve(new Blob(['fixture'])));
  expect(pdf.opened).toBe(0);
});

test('a PDF that cannot be shown says so and offers to try again', async () => {
  const app = fakes();
  Object.assign(pdf, { pages: 1, fail: true, destroyed: 0 });
  await render(app, report);
  expect(panel()?.textContent).toContain('Couldn’t show the PDF.');
  pdf.fail = false;
  await click('Try again');
  await scroll(1);
  expect(drawn()).toEqual([1]);
});

const markup = `<style>p { color: red }</style><h1>Watering</h1>
<p>Beans get <a href="https://example.test/plan">eight litres</a>.</p>
<ul><li>Monday</li> <li>Friday</li></ul><table><tr><th>Bed</th><td>Gate</td></tr></table>
<svg><title>Chart</title><text>42 litres</text><style>text{}</style></svg>
<script>document.title = 'ran'</script>`;
const frame = () => panel()!.querySelector('iframe');

test('an HTML file shows its words and runs its page only after a tap', async () => {
  const app = fakes([narrowQuery]);
  const read: unknown[] = [];
  app.ports.api.inbox.setRead = (item, readState) => {
    read.push(item);
    return Promise.resolve({ ...item, readState } as never);
  };
  const loaded = Promise.withResolvers<Blob>();
  app.ports.api.downloadAttachment = () => loaded.promise;
  await render(app, page);
  // Nothing was on screen yet, so nothing is read and there is no page to ask for.
  expect(read).toEqual([]);
  expect(named('Show page')?.hasAttribute('disabled')).toBe(true);
  await push(() => loaded.resolve(new Blob([markup])));
  expect(panel()?.querySelector('[role="document"]')?.textContent).toBe(
    'Watering\n\nBeans get eight litres.\n\n• Monday\n• Friday\n\nBed   Gate\n\nChart\n42 litres',
  );
  expect(panel()?.querySelectorAll('a')).toHaveLength(1);
  expect(read).toEqual([{ id: page.id, readRevision: 1 }]);
  expect(frame()).toBeNull();

  await click('Show page');
  expect(frame()?.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame()?.getAttribute('allow')).toContain("camera 'none'");
  expect(frame()?.getAttribute('referrerpolicy')).toBe('no-referrer');
  const source = frame()!.getAttribute('srcdoc')!;
  expect(source.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
  expect(source.endsWith(markup)).toBe(true);
  await click('Show text');
  expect(frame()).toBeNull();

  // Closed and opened again, it shows its words and waits for the next tap.
  await click('Show page');
  await click('Close file');
  const closed = { ...page, state: 'closed' as const };
  await push(() => app.events().snapshot({ ...snapshot(1), artifact: closed }));
  await push(() => app.events().snapshot({ ...snapshot(1), artifact: page }));
  expect(named('Show page')).toBeDefined();
  expect(frame()).toBeNull();
});

test('a page asked for counts as read once it is loaded', async () => {
  const app = fakes([narrowQuery]);
  const read: unknown[] = [];
  app.ports.api.inbox.setRead = (item, readState) => {
    read.push(item);
    return Promise.resolve({ ...item, readState } as never);
  };
  app.ports.api.downloadAttachment = () =>
    Promise.resolve(new Blob(['<canvas></canvas><script>draw()</script>']));
  await render(app, page);
  expect(panel()?.textContent).toContain('This file has no readable text.');
  expect(read).toEqual([]);
  await click('Show page');
  await push(() => frame()!.dispatchEvent(new Event('load')));
  expect(read).toEqual([{ id: page.id, readRevision: 1 }]);
});

test('an HTML file that cannot be loaded says so and loads at the next try', async () => {
  const app = fakes();
  app.ports.api.downloadAttachment = () => Promise.reject(new Error('offline'));
  await render(app, page);
  expect(panel()?.textContent).toContain('Couldn’t show the file.');
  app.ports.api.downloadAttachment = () => Promise.resolve(new Blob(['<p>Back</p>']));
  await click('Try again');
  expect(panel()?.textContent).toContain('Back');
});

test('the chip, row and card of a file open its sheet', async () => {
  const app = fakes();
  await render(app, page);
  await click('Close file');
  expect(document.body.textContent).toContain('File deleted');

  // The file in the message and the card of the sender open their sheets.
  app.log.length = 0;
  await click('report.pdf');
  expect(app.log).toContain('artifact open');
  await click('Close file');
  app.log.length = 0;
  await click(/Open file/);
  expect(app.log).toContain('artifact open');
  await click('Close file');

  // One file that a message shows and one that none does: each is counted once.
  await click('Texts and files, 2 in this conversation');
  const list = document.querySelector('[aria-label="Conversation files"]')!;
  expect(list.textContent).toContain('page.html');
  expect(list.textContent).toContain('Unread · From writer');
  expect(document.querySelector('[aria-label="Conversation texts"]')).toBeNull();
  app.log.length = 0;
  await click(/^page\.html/);
  expect(app.log).toContain('artifact open');
});

test('every file has one row, with its sheet, also one that no message shows', () => {
  const summary = ({ id, data: { title, revision, changedBy, updatedAt, file } }: Artifact) => ({
    ...{ id, title, revision, changedBy, updatedAt, state: 'closed' as const, unread: false },
    file: file!,
  });
  const attached = {
    reference: reference(1),
    id: upload(1),
    name: 'report.pdf',
    availability: undefined,
    occurrences: [],
  };
  const other = { ...attached, reference: reference(7), id: upload(7), name: 'notes.txt' };
  const rows = withSheets(conversationId(1), [attached, other], [summary(report), summary(page)]);
  expect(rows.map(({ name, sheet }) => [name, sheet?.id])).toEqual([
    ['report.pdf', report.id],
    ['notes.txt', undefined],
    ['page.html', page.id],
  ]);
});

test('a page is drawn with a bounded number of pixels', () => {
  expect(pixelScale(375, 500, 3)).toBe(2);
  const scale = pixelScale(1500, 2000, 2);
  expect(1500 * 2000 * scale * scale).toBeCloseTo(pagePixels);
  expect([...pagesToDraw(new Set([1, 5]), 5)]).toEqual([1, 2, 4, 5]);
});

test('a page that left the view or cannot be drawn leaves no canvas behind', async () => {
  const boxes = [1, 2].map(() => document.createElement('div'));
  let cancelled = 0;
  let shown = 0;
  const asked: number[] = [];
  const source = {
    getPage: (number: number) =>
      asked.push(number) && number === 2
        ? Promise.reject(new Error('Broken page'))
        : Promise.resolve({
            getViewport: ({ scale }: { scale: number }) => ({
              width: 600 * scale,
              height: 800 * scale,
            }),
            render: () => ({ promise: Promise.resolve(), cancel: () => (cancelled += 1) }),
            cleanup: () => {},
          }),
  };
  const pages = new PdfPages(
    source as never,
    (number) => boxes[number - 1],
    () => (shown += 1),
  );
  pages.show(new Set([1, 2]), 300);
  await Bun.sleep(1);
  expect(boxes.map((box) => box.childElementCount)).toEqual([1, 0]);
  expect(shown).toBe(1);
  // The page that failed is tried again, the drawn one is kept.
  pages.show(new Set([1, 2]), 300);
  await Bun.sleep(1);
  expect(asked).toEqual([1, 2, 2]);
  const canvas = boxes[0]!.querySelector('canvas')!;
  pages.clear();
  expect([canvas.width, canvas.height, cancelled]).toEqual([0, 0, 1]);
  // Released before it was drawn: nothing arrives afterwards.
  pages.show(new Set([1]), 300);
  pages.clear();
  await Bun.sleep(1);
  expect(boxes[0]!.childElementCount).toBe(0);
});
