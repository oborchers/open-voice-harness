/** The workbench: the parts of one question lie apart, and moving them disturbs nothing else. */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import { chromium, webkit } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { answersRead, askDrafts } from './canvas-fixture';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];

async function withDrafts(run: (url: string) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-bench-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ home, cwd, port: 0 });
  try {
    const response = await fetch(new URL('/v1/settings/canvas', runtime.url), {
      method: 'PUT',
      headers: { origin: new URL(runtime.url).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(response.status).toBe(200);
    await askDrafts(runtime.url);
    await run(runtime.url);
  } finally {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

/** Counts how often each frame of the app loaded its page. */
function countLoads() {
  if (window.top !== window) return;
  const loads: Record<string, number> = {};
  Object.assign(window, { loads });
  document.addEventListener(
    'load',
    ({ target }) => {
      if (target instanceof HTMLIFrameElement) loads[target.title] = (loads[target.title] ?? 0) + 1;
    },
    true,
  );
}

const part = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const box = async (locator: Locator) => (await locator.boundingBox())!;
const head = (page: Page, name: string) => part(page, name).locator('[data-handle]');
const draftA = 'draft-a.html';
const draftB = 'draft-b.html';

/** Waits until the camera has arrived. */
const still = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().every((run) => run.playState !== 'running'));

/** Where a part stands on its card, however far the stage is scrolled. */
async function placeOf(page: Page, name: string) {
  const [card, at] = [await box(page.locator('.decision-card')), await box(part(page, name))];
  return { ...at, x: at.x - card.x, y: at.y - card.y };
}

const places = (page: Page) =>
  Promise.all(['Question', draftA, draftB].map((name) => placeOf(page, name)));

/** Drags from the middle of a handle, and lets go unless the caller goes on. */
async function drag(page: Page, handle: Locator, dx: number, dy: number, release = true) {
  const from = await box(handle);
  const x = from.x + Math.min(40, from.width / 2);
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  if (release) await page.mouse.up();
}

const near = (value: number, expected: number) =>
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(1.5);

/** The same places: nothing moved by as much as a pixel. */
function same(boxes: Awaited<ReturnType<typeof places>>, before: typeof boxes) {
  for (const [at, now] of boxes.entries())
    for (const side of ['x', 'y', 'width', 'height'] as const) near(now[side], before[at]![side]);
}

async function open(url: string, engine: typeof chromium) {
  const browser = await engine.launch();
  const page = await browser.newPage({ baseURL: url, viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(7500);
  await page.addInitScript(countLoads);
  await page.goto('/');
  await page.waitForURL('**/canvas');
  for (const title of ['draft-a.html', 'draft-b.html'])
    await page.frameLocator(`iframe[title="${title}"]`).locator('h1').waitFor();
  await page.getByLabel('Your words').fill('Take B, but with the headline of A');
  return { browser, page };
}

/** A click moves nothing; a drag moves the part in the hand and nothing else. */
async function move(page: Page) {
  await key(page, 'Workbench').click();
  await still(page);
  const [question, a, b] = await places(page);
  await head(page, draftA).click();
  await part(page, draftB).click({ position: { x: 20, y: 8 } });
  same(await places(page), [question!, a!, b!]);

  // Escape puts the part back where it was taken up, also across the other page.
  await drag(page, head(page, draftA), b!.x - a!.x, 40, false);
  near((await placeOf(page, draftA)).y, a!.y + 40);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  near((await placeOf(page, draftA)).x, a!.x);
  near((await placeOf(page, draftA)).y, a!.y);

  // Down and across the other draft, whose page must not keep the pointer.
  await drag(page, head(page, draftA), b!.x - a!.x, b!.height + 20);
  const moved = await placeOf(page, draftA);
  near(moved.x, b!.x);
  near(moved.y, a!.y + b!.height + 20);
  same([await placeOf(page, 'Question')], [question!]);
  near((await placeOf(page, draftB)).x, b!.x);
  near((await placeOf(page, draftB)).y, b!.y);
  return moved;
}

/** Resizing, putting away, bringing back and laying a sheet beside leave the rest in place. */
async function arrange(page: Page) {
  const grip = part(page, draftB).locator('xpath=ancestor::*[@data-part]//*[@data-grip]');
  await grip.scrollIntoViewIfNeeded();
  const [, a, b] = await places(page);
  await drag(page, grip, 60, 40);
  const wider = await placeOf(page, draftB);
  near(wider.width, b!.width + 60);
  same([await placeOf(page, draftA)], [a!]);

  const before = await places(page);
  await key(page, 'Put away Facts').click();
  await page.locator('[aria-label="Facts"]').waitFor({ state: 'hidden' });
  same(await places(page), before);
  await key(page, 'Bring back Facts').click();
  await page.locator('[aria-label="Facts"]').waitFor();
  same(await places(page), before);

  await key(page, 'Add Notes on the start page').click();
  await page.getByText('The photo of the shop window arrives on Friday.').waitFor();
  same(await places(page), before);
  await page.frameLocator('iframe[title="layout.html"]').locator('h1').waitFor();
}

for (const engine of [chromium, webkit])
  test(`a question is taken apart, answered and the next card comes, in ${engine.name()}`, async () => {
    await withDrafts(async (url) => {
      const { browser, page } = await open(url, engine);
      try {
        const card = await places(page);
        const moved = await move(page);
        await arrange(page);

        // Back on the card everything stands as it did, and the bench kept its layout.
        await key(page, 'Card').click();
        await still(page);
        same(await places(page), card);
        await key(page, 'Workbench').click();
        await still(page);
        same([await placeOf(page, draftA)], [moved]);

        const loads = await page.evaluate(() => (window as unknown as { loads: object }).loads);
        // Also the page of the sheet that was added, which the card does not show.
        expect(loads).toEqual({ 'draft-a.html': 1, 'draft-b.html': 1, 'layout.html': 1 });
        expect(await page.getByLabel('Your words').inputValue()).toBe(
          'Take B, but with the headline of A',
        );

        await part(page, 'Question')
          .getByRole('button', { name: /^B Draft B/ })
          .click();
        await page.getByRole('heading', { name: 'Do we service the oven in January?' }).waitFor();
        expect(await key(page, 'Card').getAttribute('aria-pressed')).toBe('true');
        expect((await answersRead(url)).map(({ kind }) => kind)).toEqual(['answer']);
      } finally {
        await browser.close();
      }
    });
  }, 60_000);

test('on a phone there is no workbench', async () => {
  await withDrafts(async (url) => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        baseURL: url,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      });
      await page.goto('/');
      await page.waitForURL('**/canvas');
      await part(page, draftA).waitFor();
      expect(await key(page, 'Workbench').count()).toBe(0);
      if (screenshots) await page.screenshot({ path: join(screenshots, 'phone-390.png') });
    } finally {
      await browser.close();
    }
  });
}, 60_000);
