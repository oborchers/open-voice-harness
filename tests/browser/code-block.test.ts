import { afterEach, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  chromium,
  webkit,
  type Browser,
  type BrowserType,
  type Locator,
  type Page,
} from 'playwright';
import { conversationId } from '@ovh/core';
import { startTestRuntime } from '../fixtures/runtime';
import { client, provider } from '../integration/live-tool-helper';
import { cleanup, workspace } from '../integration/mcp-helpers';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { name: '390x844', width: 390, height: 844, phone: true },
  { name: '1440x900', width: 1440, height: 900, phone: false },
] as const;
type Layout = (typeof layouts)[number];

const drawing = [
  'Desk ──order──► Depot, the order waits here ──────► Courier',
  '                  ▲                    │            │',
  '  answer on its own                    │ picks up   ▼',
  '                  │                    ▼          ◄─┘',
  '                  └── running round works on it ┌─────┐',
  '                                                └─────┘',
].join('\n');
const wide = `const row = '${'wide '.repeat(120)}';`;
const long = Array.from({ length: 80 }, (_, line) => `line ${line + 1}`).join('\n');
const answer = [
  '## The idea: a letter box',
  'The desk starts a courier by itself. A round that is **already out** cannot be reached, so the desk leaves the order ready and the courier picks it up.',
  '```\n' + drawing + '\n```',
  '### How it works',
  '1. **In the depot:** a new kind of courier that collects instead of being sent.\n2. **On the road:** the courier asks for the next order.\n3. A block inside a list:\n\n   ```ts\n   ' +
    wide +
    '\n   ```',
  '| Stop | State |\n| --- | --- |\n| Depot | open |',
  '```text\n' + long + '\n```',
].join('\n\n');

/** A running app whose typed answer is the sample and whose voice the test speaks for. */
function fixture() {
  const options = workspace(`[auth]
mode="none"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
[profile.summary]
enabled = false
`);
  const gpt = provider();
  const app = startTestRuntime(options, {
    liveSockets: gpt.factory,
    textModel: { turn: () => Promise.resolve({ text: answer, toolCalls: [], finish: 'stop' }) },
  });
  cleanup.push(() => app.close());
  const id = conversationId(app.store.conversations.selected(options.cwd)!);
  return { app, gpt, id };
}
type Fixture = ReturnType<typeof fixture>;

async function visit(
  engine: BrowserType,
  { app, id }: Fixture,
  { width, height, phone }: Layout,
  colorScheme: 'light' | 'dark' = 'light',
) {
  const browser: Browser = await engine.launch();
  cleanup.push(() => void browser.close());
  const page = await browser.newPage({
    colorScheme,
    viewport: { width, height },
    reducedMotion: 'reduce',
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
  });
  page.setDefaultTimeout(7500);
  await page.addInitScript(() => {
    // The real clipboard asks for a permission that not every engine can grant in a test.
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          (window as Window & { copied?: string }).copied = text;
          return Promise.resolve();
        },
      },
    });
  });
  await page.goto(new URL(`/c/${id}`, app.url).href);
  return page;
}

async function ask({ app, id }: Fixture) {
  const sent = await fetch(new URL(`/v1/conversations/${id}/messages`, app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ text: 'How does the letter box work?' }),
  });
  expect(sent.status).toBe(200);
}

const pageWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);
const copied = (page: Page) => page.evaluate(() => (window as Window & { copied?: string }).copied);
const sizes = (node: Element) => ({
  width: node.clientWidth,
  fullWidth: node.scrollWidth,
  height: node.clientHeight,
  fullHeight: node.scrollHeight,
});

/** Every character of a drawing takes the same room, so its lines stay under each other. */
function uneven(node: Element): string[] {
  const context = document.createElement('canvas').getContext('2d')!;
  const style = getComputedStyle(node);
  context.font = `${style.fontSize} ${style.fontFamily}`;
  const cell = context.measureText('m').width;
  return [...'x │─┌┐└┘├┤┬┴┼═║╔╗╚╝╭╮╰╯▲▼◄►▶◀△▽←→↑↓↔⇒•·…'].filter(
    (sign) => Math.abs(context.measureText(sign).width - cell) > 0.01,
  );
}

async function screenshot(page: Page, name: string) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, `${name}.png`) });
}

async function showsCards(page: Page, layout: Layout) {
  const log = page.getByRole('log');
  await log.getByRole('heading', { name: 'The idea: a letter box' }).waitFor();
  const blocks = log.locator('.code-block');
  expect(await blocks.locator('span.truncate').allTextContents()).toEqual(['Code', 'ts', 'text']);
  expect(await pageWidth(page)).toBe(layout.width);
  const listed = await log.locator('li .code-block pre').evaluate(sizes);
  expect(listed.fullWidth).toBeGreaterThan(listed.width);
  expect(await blocks.first().locator('pre').evaluate(uneven)).toEqual([]);

  await blocks.first().getByRole('button', { name: 'Copy code' }).click();
  await blocks.first().getByRole('status').filter({ hasText: 'Copied' }).waitFor();
  expect(await copied(page)).toBe(drawing);
}

async function enlarges(page: Page, layout: Layout) {
  const log = page.getByRole('log');
  const open = (block: number) =>
    log.locator('.code-block').nth(block).getByRole('button', { name: 'Enlarge code' }).click();
  const dialog = page.getByRole('dialog');
  const closed = () => dialog.waitFor({ state: 'detached' });
  const address = page.url();

  await open(1);
  const area = dialog.locator('pre');
  expect((await area.evaluate(sizes)).fullWidth).toBeGreaterThan(layout.width);
  expect(await area.evaluate((node) => node === document.activeElement)).toBe(true);
  // Playwright's WebKit scrolls no focused area by keyboard.
  if (page.context().browser()!.browserType().name() === 'chromium') {
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('[role=dialog] pre')!.scrollLeft > 0);
  }
  await dialog.getByRole('button', { name: 'Copy code' }).click();
  expect(await copied(page)).toBe(wide);
  // A key that the keyboard reaches shows its tooltip, and one Escape still closes the view.
  await dialog.getByRole('button', { name: 'Close' }).focus();
  await page.getByRole('tooltip').waitFor();
  await page.keyboard.press('Escape');
  await closed();
  // The focus returns to the key that opened the view.
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Enlarge code',
  );

  await open(2);
  const full = await area.evaluate(sizes);
  expect(full.fullHeight).toBeGreaterThan(full.height);
  const box = (await dialog.boundingBox())!;
  expect([box.width, box.height]).toEqual([layout.width, layout.height]);
  const engine = page.context().browser()!.browserType().name();
  await screenshot(page, `nachher-enlarged-${engine}-${layout.name}`);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await closed();

  await open(0);
  await dialog.waitFor();
  await page.goBack();
  await closed();
  expect(page.url()).toBe(address);
  expect(await pageWidth(page)).toBe(layout.width);
}

for (const engine of [chromium, webkit])
  for (const layout of layouts)
    test(`code blocks copy, enlarge and close (${engine.name()}, ${layout.name})`, async () => {
      const running = fixture();
      await ask(running);
      const page = await visit(engine, running, layout);
      await showsCards(page, layout);
      await enlarges(page, layout);
    }, 30_000);

/** Speaks an answer piece by piece and leaves the fence of its block open. */
for (const engine of [chromium, webkit])
  test(`a block that is still arriving is already a card (${engine.name()})`, async () => {
    const running = fixture();
    const page = await visit(engine, running, layouts[0]);
    // The page only reads along, while another client holds the call.
    await client(running.app.url, cleanup);
    const say = (delta: string) =>
      running.gpt.receive({
        type: 'session.output_transcript.delta',
        response_id: 'drawing',
        delta,
      });
    say('Here it is:\n\n```\nDesk ──► Depot');
    const block = page.getByRole('log').locator('.code-block');
    await block.getByText('Desk ──► Depot').waitFor();
    await block.getByRole('button', { name: 'Enlarge code' }).click();
    const dialog = page.getByRole('dialog');
    say(' ──► Courier');
    // The open view follows the block while it grows.
    await dialog.getByText('Courier').waitFor();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await block.getByRole('button', { name: 'Copy code' }).click();
    expect(await copied(page)).toBe('Desk ──► Depot ──► Courier');
  }, 30_000);

/** Escape and Back close only the enlarged block, never what lies under it. */
async function closesAlone(page: Page, surface: Locator) {
  for (const leave of ['Escape', 'Back']) {
    await surface.getByRole('button', { name: 'Enlarge code' }).click();
    await page.getByRole('heading', { name: 'Code' }).waitFor();
    // Radix hands Escape to the new top layer one frame after it shows.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
    if (leave === 'Back') await page.goBack();
    else await page.keyboard.press('Escape');
    await page.getByRole('heading', { name: 'Code' }).waitFor({ state: 'detached' });
    await surface.locator('.code-block').waitFor();
  }
}

const block = '```\n' + drawing + '\n```';

for (const engine of [chromium, webkit])
  test(`a block in a text and in the inbox shows the same card (${engine.name()})`, async () => {
    const running = fixture();
    await client(running.app.url, cleanup);
    const shown = running.gpt.result('plan');
    running.gpt.call('plan', 'artifact', {
      action: 'open',
      title: 'Plan',
      text: block,
      id: null,
      edits: null,
      revision: null,
      result_id: null,
      offset: null,
    });
    await shown;

    const time = new Date().toISOString();
    const item = {
      kind: 'notice',
      id: 'msg_00000000000000000000000001',
      preview: 'Route',
      source: 'Desk',
      sourceRef: 'source_demo',
      origin: { conversationId: running.id, title: 'Demo', createdAt: time },
      validity: 'current',
      delivery: 'accepted',
      time,
      readState: 'unread',
      readRevision: 0,
    };
    const page = await visit(engine, running, layouts[0]);
    await page.route(/\/v1\/inbox(\?|\/msg_[0-9A-Z]+\?)/, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/v1/inbox') return route.fulfill({ json: { item, text: block } });
      const items = url.searchParams.get('kind') === 'notice' ? [item] : [];
      return route.fulfill({ json: { items } });
    });

    const text = page.getByRole('region', { name: 'Plan' });
    await closesAlone(page, text);
    await text.getByRole('button', { name: 'Close text' }).click();

    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: /Inbox/ }).click();
    const list = page.getByRole('list', { name: 'Inbox items' });
    await list.getByRole('button', { name: /Route/ }).click();
    await closesAlone(page, list);
  }, 30_000);
