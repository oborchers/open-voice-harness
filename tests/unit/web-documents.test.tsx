/** Sheets to read on the canvas, beside the questions. */
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import type { Document as Sheet, FolderEvent } from '@ovh/core/contracts';
import { ApiError } from '../../apps/web/platform/api';
import { canvasApi } from '../../apps/web/platform/api-canvas';
import { decision, decisionId } from './web-canvas-fixtures';
import { fakes, type Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

const at = '2027-01-02T07:00:00.000Z';
const brief = (extra: Partial<Sheet> = {}): Sheet => ({
  id: `doc_${'1'.padStart(26, '0')}` as Sheet['id'],
  series: 'morning-brief',
  edition: '2027-01-02',
  state: 'current',
  revision: 1,
  title: 'Morning briefing',
  text: 'The tiler starts at nine.',
  refs: [],
  sender: 'chief',
  created_at: at,
  updated_at: at,
  ...extra,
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
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
function app(sheets: Sheet[], phone = true) {
  const value = fakes(phone ? ['(max-width: 760px)'] : []);
  value.canvasPreview = true;
  value.decisions = [decision(1)];
  value.documents = sheets;
  return value;
}
const text = () => document.body.textContent ?? '';
const control = (name: string) =>
  [...document.querySelectorAll('button')].find((one) =>
    (one.textContent ?? '').trim().startsWith(name),
  );
async function click(name: string) {
  const found = control(name);
  if (!found) throw new Error(`No button ${name} in ${text()}`);
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settle();
}
const sheet = () => document.querySelector('section[aria-label="Sheet"]');
async function changed(value: Fakes, type: string) {
  await act(async () => {
    const event = { type, seq: 9, folder: '/work/inventory' };
    value.events().event(event as unknown as FolderEvent);
    await Promise.resolve();
  });
  await settle();
}

test('without a sheet nothing is added to the canvas', async () => {
  await render(app([]));
  expect(text()).not.toContain('To read');
});

test('a sheet is read on the phone and "Seen" takes it away', async () => {
  const value = app([brief({ topic: 'Household' })]);
  await render(value);
  expect(text()).toContain('To read');
  expect(text()).toContain('chief · Household');
  await click('Morning briefing');
  expect(sheet()?.textContent).toContain('The tiler starts at nine.');
  expect(text()).not.toContain('Nothing to decide');
  await click('Back');
  expect(sheet()).toBeNull();
  await click('Morning briefing');
  value.fail.add('finish morning-brief 2027-01-02');
  await click('Seen');
  expect(text()).toContain('Not received yet');
  value.fail.clear();
  await click('Seen');
  expect(value.log).toContain('finish morning-brief 2027-01-02');
  expect(sheet()).toBeNull();
  expect(text()).not.toContain('To read');
});

test('a sheet names questions with their state and opens one', async () => {
  const value = app(
    [
      brief({
        refs: ['q1', 'later'],
        decisions: [
          { ref: 'q1', id: decisionId(1), question: 'Question 1?', state: 'open' },
          { ref: 'later' },
        ],
      }),
    ],
    false,
  );
  await render(value);
  await click('Morning briefing');
  const named = document.querySelector('ul[aria-label="Questions in this sheet"]')!;
  expect(named.children).toHaveLength(1);
  expect(named.textContent).toBe('Question 1?Open');
  await act(async () => {
    named.querySelector('button')!.click();
    await Promise.resolve();
  });
  await settle();
  expect(sheet()).toBeNull();
  expect(document.querySelector('h2[tabindex]')?.textContent).toBe('Question 1?');
});

test('the sheets follow the server, also when a named question changes', async () => {
  const value = app([brief()], false);
  await render(value);
  value.documents = [brief({ title: 'Evening briefing' })];
  await changed(value, 'document.changed');
  expect(text()).toContain('Evening briefing');
  value.documents = [];
  await changed(value, 'decision.changed');
  expect(text()).not.toContain('To read');
});

test('sheets that cannot be loaded say so and can be asked for again', async () => {
  const value = app([brief()]);
  value.fail.add('documents');
  await render(value);
  await act(() => Bun.sleep(1500));
  await settle();
  expect(text()).toContain('The sheets could not be loaded.');
  value.fail.clear();
  await click('Try again');
  expect(text()).toContain('Morning briefing');
});

test('every page of the sheets is read and one issue is finished', async () => {
  const asked: { path: string; body?: unknown }[] = [];
  const answers = [
    Response.json({ documents: [brief()], next: 'a b' }),
    Response.json({ documents: [] }),
    Response.json(brief({ state: 'finished' })),
    Response.json({ error: 'Document not found' }, { status: 404 }),
  ];
  const fetch = ((path: string, init?: RequestInit) => {
    const body = init?.body ? { body: JSON.parse(init.body as string) as unknown } : {};
    asked.push({ path, ...body });
    return Promise.resolve(answers.shift()!);
  }) as typeof globalThis.fetch;
  const api = canvasApi(
    fetch,
    async <T,>(path: string) => (await fetch(path)).json() as Promise<T>,
  );
  const [first] = await api.documents();
  await api.finishDocument(first!);
  expect(asked.slice(0, 2).map(({ path }) => path)).toEqual([
    '/v1/documents',
    '/v1/documents?cursor=a%20b',
  ]);
  expect(asked[2]).toEqual({
    path: `/v1/documents/${first!.id}/finish`,
    body: { series: 'morning-brief', edition: '2027-01-02' },
  });
  expect(api.finishDocument(first!)).rejects.toBeInstanceOf(ApiError);
});
