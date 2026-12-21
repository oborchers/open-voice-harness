import { afterEach, expect, test } from 'bun:test';
import { chromium, type Locator, type Page } from 'playwright';
import { conversationId } from '@ovh/core';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from '../integration/mcp-helpers';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

const columns = ['Suite', 'Result', 'Duration', 'Failing file', 'Owner', 'Next step'];
const cells = [
  'browser',
  'failed',
  '3 min',
  'tests/browser/composer-layout.test.ts',
  'ui',
  'rerun',
];
const row = (values: string[]) => `| ${values.join(' | ')} |`;
const report = [row(columns), row(columns.map(() => '---')), row(cells)].join('\n');

/** The table is wider than its place, scrolls by keyboard and leaves the page as wide as it was. */
async function expectOwnScrolling(page: Page, within: Locator) {
  const region = within.getByRole('region', { name: 'Table' });
  await region.waitFor();
  const [shown, full] = await region.evaluate((node) => [node.clientWidth, node.scrollWidth]);
  expect(full).toBeGreaterThan(shown);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await region.focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction((node) => node.scrollLeft > 0, await region.elementHandle());
}

test('a wide table scrolls on its own on a phone, in the transcript and the inbox', async () => {
  const browser = await chromium.launch();
  cleanup.push(() => void browser.close());
  const options = workspace(`[auth]
mode="none"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`);
  const app = startTestRuntime(options, {
    textModel: { turn: () => Promise.resolve({ text: report, toolCalls: [], finish: 'stop' }) },
  });
  cleanup.push(() => app.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(7500);
  const id = conversationId(app.store.conversations.selected(options.cwd)!);
  const sent = await fetch(new URL(`/v1/conversations/${id}/messages`, app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ text: 'Report the test run' }),
  });
  expect(sent.status).toBe(200);

  const time = new Date().toISOString();
  const item = {
    kind: 'notice',
    id: 'msg_00000000000000000000000001',
    preview: 'Test report',
    source: 'Desk',
    sourceRef: 'source_demo',
    origin: { conversationId: id, title: 'Demo', createdAt: time },
    validity: 'current',
    delivery: 'accepted',
    time,
    readState: 'unread',
    readRevision: 0,
  };
  await page.route(/\/v1\/inbox(\?|\/msg_[0-9A-Z]+\?)/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/v1/inbox') return route.fulfill({ json: { item, text: report } });
    const items = url.searchParams.get('kind') === 'notice' ? [item] : [];
    return route.fulfill({ json: { items } });
  });

  await page.goto(new URL(`/c/${id}`, app.url).href);
  await expectOwnScrolling(page, page.getByRole('log'));
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /Inbox/ }).click();
  const list = page.getByRole('list', { name: 'Inbox items' });
  await list.getByRole('button', { name: /Test report/ }).click();
  await expectOwnScrolling(page, list);
}, 30000);
