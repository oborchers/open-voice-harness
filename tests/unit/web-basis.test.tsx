/** What a question rests on, beside it on the card: pictures, PDFs, pages, other files, sheets. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { Document as Sheet, FileDownloadTicket } from '@ovh/core/contracts';
import { decision } from './web-canvas-fixtures';
import { fakes, type Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;
const at = '2027-01-02T07:00:00.000Z';
const sheet = (n: number, extra: Partial<Sheet> = {}): Sheet => ({
  id: id('doc', n) as Sheet['id'],
  series: `s${n}`,
  edition: '1',
  state: 'current',
  revision: 1,
  title: `Comparison ${n}`,
  text: 'Grey costs less.',
  refs: [],
  sender: 'chief',
  created_at: at,
  updated_at: at,
  ...extra,
});
const file = (n: number, name: string, media_type: string): FileDownloadTicket => ({
  file_id: id('upl', n) as FileDownloadTicket['file_id'],
  name,
  media_type,
  size: 3,
  download_url: 'http://127.0.0.1/once',
  expires_at: at,
});

let unmount = () => {};
afterEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  unmount = () => {};
  document.body.innerHTML = '';
});

async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  for (let i = 0; i < 8; i++) await act(() => Bun.sleep(1));
}
function app(refs: string[], files: FileDownloadTicket[], sheets: Sheet[] = []) {
  const value = fakes(['(max-width: 760px)']);
  value.canvasPreview = true;
  value.decisions = [decision(1, { refs })];
  value.documents = sheets;
  value.basisFiles = Object.fromEntries(files.map((one) => [one.file_id, one]));
  return value;
}
const part = (name: string) => document.querySelector(`section[aria-label="${name}"]`);
const link = (name: string) => part(name)?.querySelector('a[aria-label="Download file"]');

test('a picture and a page show, any other file has its name and a download', async () => {
  const files = [
    file(1, 'tiles.png', 'image/png'),
    file(2, 'offer.html', 'text/html'),
    file(3, 'numbers.csv', 'text/csv'),
  ];
  const value = app(
    files.map((one) => one.file_id),
    files,
  );
  await render(value);
  expect(part('tiles.png')?.querySelector('img')?.getAttribute('src')).toBe(
    `/v1/files/${id('upl', 1)}/content`,
  );
  const frame = part('offer.html')?.querySelector('iframe');
  expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
  expect(value.log).toContain(`bytes ${id('upl', 2)}`);
  expect(part('numbers.csv')?.querySelector('img, iframe')).toBeNull();
  expect(link('numbers.csv')?.getAttribute('href')).toBe(`/v1/files/${id('upl', 3)}/content`);
  expect(value.log).not.toContain(`bytes ${id('upl', 3)}`);
});

test('a PDF is loaded to be drawn, and a file that is gone says so', async () => {
  const value = app([id('upl', 1), id('upl', 9)], [file(1, 'offer.pdf', 'application/pdf')]);
  value.fail.add(`file ${id('upl', 9)}`);
  await render(value);
  expect(link('offer.pdf')).not.toBeNull();
  await act(() => Bun.sleep(3500));
  expect(document.body.textContent).toContain('The content could not be loaded.');
}, 10_000);

test('a sheet named by the question shows beside it with its files, and not as a card', async () => {
  const basis = sheet(1, { basis: true, refs: [id('upl', 1)] });
  const value = app([basis.id], [file(1, 'plan.png', 'image/png')], [basis]);
  await render(value);
  expect(part('Comparison 1')?.textContent).toContain('Grey costs less.');
  expect(part('plan.png')?.querySelector('img')).not.toBeNull();
  expect(document.body.textContent).toContain('1 left');
  expect(document.body.textContent).not.toContain('2 left');
});

test('a sheet to read shows its files under its text', async () => {
  const value = app(
    [],
    [file(1, 'plan.png', 'image/png')],
    [sheet(2, { refs: [id('upl', 1), 'q1'] })],
  );
  value.decisions = [];
  await render(value);
  expect(document.querySelector('section[aria-label="Sheet"] img')).not.toBeNull();
});
