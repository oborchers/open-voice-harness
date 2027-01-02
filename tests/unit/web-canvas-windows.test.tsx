/** What the windows seen from afar show, and the card of a text that only lies there. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { Artifact, CanvasItem, Decision } from '@ovh/core/contracts';
import { decision } from './web-canvas-fixtures';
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

const place = (n: number) => ({
  id: `itm_${String(n).padStart(26, '0')}` as CanvasItem['id'],
  number: n,
  on_canvas: false,
  pinned: false,
  views: [],
});

const artifact = (id: string, data: object): Artifact =>
  ({
    id,
    sessionId: 'ses_1',
    state: 'open',
    data: {
      title: id,
      text: 'Words of the text.',
      revision: 1,
      changedBy: 'user',
      updatedAt: '2027-01-02T08:00:00.000Z',
      topic: 'Fair',
      ...data,
    },
  }) as unknown as Artifact;

const file = (id: string, name: string, media_type: string) => ({
  file_id: id,
  name,
  media_type,
  size: 4,
  download_url: '',
  expires_at: '2027-01-03T08:00:00.000Z',
});

const files = [
  file('upl_image', 'stand.png', 'image/png'),
  file('upl_pdf', 'offer.pdf', 'application/pdf'),
  file('upl_page', 'page.html', 'text/html'),
  file('upl_video', 'walk.mp4', 'video/mp4'),
  file('upl_sound', 'call.mp3', 'audio/mpeg'),
  file('upl_other', 'list.csv', 'text/csv'),
];

/** Older than the newest three of its topic, so nothing loads it before the topic is looked at. */
const older = ['art_a', 'art_b'].map((id) => artifact(id, {}));

const texts = [
  ...older,
  artifact('art_note', {}),
  artifact('art_photo', {
    file: { id: 'upl_photo', name: 'photo.png', mediaType: 'image/png', size: 4 },
  }),
];

const questions: Decision[] = [
  decision(1, { refs: ['upl_image', 'upl_pdf'], topic: 'Fair' }),
  decision(2, { refs: ['upl_page', 'upl_video'], topic: 'Roof' }),
  decision(3, { refs: ['upl_sound', 'upl_other'], topic: 'Garden' }),
  decision(4, { refs: ['doc_plan'], topic: 'School', deadline: '2020-01-01T08:00:00.000Z' }),
];

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset['stage'] === undefined ? 0 : 2320;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset['stage'] === undefined ? 0 : 900;
    },
  });
});

async function render(change?: (value: Fakes) => void): Promise<Fakes> {
  const value = fakes([]);
  value.canvasPreview = true;
  value.decisions = questions;
  for (const one of texts) value.artifacts[one.id] = one;
  for (const one of files) value.basisFiles[one.file_id] = one as never;
  value.documents = [
    {
      id: 'doc_plan',
      title: 'Plan',
      text: 'Beans behind the shed.',
      refs: [],
      created_at: '2027-01-02T07:00:00.000Z',
    } as never,
  ];
  value.canvasItems = texts.map((one, n) => ({
    ...place(n + 10),
    ref: one.id,
    kind: 'artifact',
    title: one.data.title,
    topic: 'Fair',
  }));
  change?.(value);
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  return value;
}

const buttons = () => [...document.querySelectorAll('button')];
const named = (name: string) =>
  buttons().find((one) =>
    (one.getAttribute('aria-label') ?? one.textContent ?? '').includes(name),
  )!;
async function click(control: HTMLElement) {
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
  await settle();
}
const all = () =>
  [...document.querySelectorAll<HTMLElement>('[aria-label="View"] button')].find(
    (one) => one.textContent === 'Overview',
  )!;
const far = () => document.querySelector<HTMLElement>('[aria-label="Fields"]')!;

test('each window shows what its thing holds, and nothing loads before the first look', async () => {
  const value = await render();
  expect(far().querySelectorAll('[data-window]')).toHaveLength(0);
  await click(all());
  await settle();
  const shown = (selector: string) => far().querySelectorAll(selector).length;
  expect(shown('[data-window="question"]')).toBe(4);
  // The newest three texts of the topic; the oldest shows with the topic alone.
  expect(shown('[data-window="text"]')).toBe(3);
  expect(shown('img.win-picture')).toBe(2);
  expect(shown('.win-frame iframe[sandbox=""]')).toBe(1);
  expect(shown('.win-video video')).toBe(1);
  // Sound and other files are named, and so is a PDF that cannot be drawn here.
  const words = far().textContent;
  for (const name of ['call.mp3', 'list.csv', 'offer.pdf']) expect(words).toContain(name);
  for (const text of ['Words of the text.', 'Beans behind the shed.'])
    expect(words).toContain(text);
  expect(words).toContain('Overdue since');
  expect(value.log).toContain('bytes upl_pdf');
});

test('a text that is still on its way shows as a card that waits for it', async () => {
  await render((value) => {
    value.ports.api.referencedArtifact = () => new Promise(() => {});
  });
  await click(all());
  await click(named('art_note'));
  expect(document.querySelector('[data-stage] > .ride')!.textContent).not.toContain('Fair ·');
});

test('a text that cannot be read says so, offers another try and the way back', async () => {
  await render((value) => {
    value.ports.api.referencedArtifact = () => Promise.reject(new Error('offline'));
  });
  await click(all());
  await click(named('art_note'));
  const card = () => document.querySelector('[data-stage] > .ride')!.textContent;
  expect(card()).toContain('Couldn’t load the text.');
  await click(named('Try again'));
  await click(named('Back to what waits'));
  expect(card()).not.toContain('Couldn’t load the text.');
});

test('a text of a conversation opens to be read and leads back to what waits', async () => {
  await render();
  await click(all());
  await click(named('art_note'));
  expect(far().dataset['field']).toBeUndefined();
  expect(document.querySelector('[data-stage] > .ride')!.textContent).toContain('art_note');
  expect(document.querySelector('[data-stage] > .ride')!.textContent).toContain('Fair ·');
  await click(named('Back to what waits'));
  expect(document.querySelector('h2[tabindex]')?.textContent).toContain('Question 4?');
});
