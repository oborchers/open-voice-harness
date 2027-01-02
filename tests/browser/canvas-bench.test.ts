/** The workbench: a question with its parts and things beside it, kept by the server. */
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
const view = (page: Page, name: string) =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name });
const box = async (locator: Locator) => (await locator.boundingBox())!;
const thing = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const draftA = 'draft-a.html';
const draftB = 'draft-b.html';
const notes = 'Notes on the start page';
const words = 'Take B, but with the headline of A';

/** Waits until the camera has arrived. */
const still = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().every((run) => run.playState !== 'running'));

/** The head by which a window is taken up, of a part or of a thing. */
const head = (page: Page, name: string) =>
  name.endsWith('.html')
    ? part(page, name).locator('[data-handle]')
    : thing(page, name).locator('[data-handle]');

/** The whole window that holds a part or a thing. */
const frame = (page: Page, name: string) =>
  name.endsWith('.html')
    ? page.locator('[data-part]').filter({ has: part(page, name) })
    : thing(page, name);

const places = (page: Page) => Promise.all([draftA, draftB].map((name) => box(frame(page, name))));

const near = (value: number, expected: number) =>
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(1.5);

/** The same places: nothing moved by as much as a pixel. */
async function same(page: Page, before: Awaited<ReturnType<typeof places>>) {
  const now = await places(page);
  for (const [at, one] of now.entries())
    for (const side of ['x', 'y', 'width', 'height'] as const) near(one[side], before[at]![side]);
}

/** Drags from the middle of a handle, and lets go unless the caller goes on. */
async function drag(page: Page, handle: Locator, x: number, y: number, release = true) {
  const from = await box(handle);
  await page.mouse.move(from.x + Math.min(40, from.width / 2), from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 12 });
  if (release) await page.mouse.up();
}

/** Every command that the page sends is answered before the next step. */
const settled = (page: Page, act: () => Promise<unknown>) =>
  Promise.all([page.waitForResponse('**/v1/canvas?class=bench'), act()]);

async function open(url: string, engine: typeof chromium) {
  const browser = await engine.launch();
  const page = await browser.newPage({ baseURL: url, viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(7500);
  await page.addInitScript(countLoads);
  await page.goto('/');
  await page.waitForURL('**/canvas');
  for (const title of [draftA, draftB])
    await page.frameLocator(`iframe[title="${title}"]`).locator('h1').waitFor();
  await page.getByLabel('Your words').fill(words);
  return { browser, page };
}

const loads = (page: Page) =>
  page.evaluate(() => (window as unknown as { loads: Record<string, number> }).loads);

/** From the card the question lies there with its parts; card and workbench share the pages. */
async function lay(page: Page) {
  // The card that only stood there is taken along while nothing lies there yet.
  await view(page, 'Workbench').click();
  await head(page, draftA).waitFor();
  await still(page);
  const laid = await places(page);
  await view(page, 'Card').click();
  await still(page);
  await view(page, 'Workbench').click();
  await still(page);
  await same(page, laid);
  expect(await loads(page)).toEqual({ [draftA]: 1, [draftB]: 1 });
  expect(await page.getByLabel('Your words').inputValue()).toBe(words);
}

/** A thing of the overview is held over the switch until the workbench opens, and let go. */
async function carry(page: Page) {
  await view(page, 'Overview').click();
  await still(page);
  const window = page.locator('.win-press[aria-label*="Notes on the start page"]');
  const key = await box(view(page, 'Workbench'));
  await drag(page, window, key.x + key.width / 2, key.y + key.height / 2, false);
  await page.locator('[data-surface]').waitFor();
  await still(page);
  await page.mouse.move(300, 700, { steps: 8 });
  await page.locator('[data-preview]').waitFor();
  await settled(page, () => page.mouse.up());
  await thing(page, notes).getByText('The photo of the shop window').waitFor();
}

/** A drag moves one window; Escape puts it back; a side fills its half; undo takes it back. */
async function arrange(page: Page) {
  const [a, b] = await places(page);
  const grabbed = await box(head(page, draftA));
  // A draft is as high as the surface, so it moves across only.
  await drag(page, head(page, draftA), grabbed.x - 100, grabbed.y + 120, false);
  expect((await box(frame(page, draftA))).x).toBeLessThan(a!.x - 100);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await same(page, [a!, b!]);

  // Against the right side of the stage, across the other page, which keeps no pointer.
  const stage = await box(page.locator('[data-surface]'));
  await drag(
    page,
    head(page, draftA),
    stage.x + stage.width - 4,
    stage.y + stage.height / 2,
    false,
  );
  await page.locator('[data-zone="right"]').waitFor();
  await settled(page, () => page.mouse.up());
  const half = await box(frame(page, draftA));
  near(half.x + half.width, stage.x + stage.width - 6);
  near(half.width, stage.width / 2 - 12);
  near((await box(frame(page, draftB))).x, b!.x);

  await settled(page, () => page.keyboard.press('ControlOrMeta+z'));
  await same(page, [a!, b!]);
  await settled(page, () => head(page, draftB).dblclick({ position: { x: 30, y: 16 } }));
  near((await box(frame(page, draftB))).width, stage.width - 12);
  await settled(page, () => head(page, draftB).dblclick({ position: { x: 30, y: 16 } }));
  await same(page, [a!, b!]);

  // The corner resizes, and the place stays after a reload.
  const grip = frame(page, draftB).locator('[data-grip]');
  const corner = await box(grip);
  await settled(page, () => drag(page, grip, corner.x - 80, corner.y - 60));
  const small = await box(frame(page, draftB));
  expect(small.width).toBeLessThan(b!.width - 60);
  return [await box(frame(page, draftA)), small];
}

/** What a sender moves says who did it, and one key takes it back. */
async function bySender(page: Page, url: string) {
  const call = (body: object) =>
    fetch(new URL('/v1/canvas/commands', url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ class: 'bench', sender: 'website-agent', ...body }),
    });
  const { items } = (await (await call({ action: 'list' })).json()) as {
    items: { number: number; title: string }[];
  };
  const number = items.find(({ title }) => title === notes)!.number;
  const before = await box(thing(page, notes));
  expect((await call({ action: 'move', item: number, x: 100, y: 0 })).status).toBe(200);
  await thing(page, notes).getByText('by website-agent').waitFor();
  await settled(page, () => thing(page, notes).getByRole('button', { name: 'Undo' }).click());
  await thing(page, notes).getByText('by website-agent').waitFor({ state: 'detached' });
  near((await box(thing(page, notes))).x, before.x);
}

for (const engine of [chromium, webkit])
  test(`a question and a sheet are arranged, kept and answered, in ${engine.name()}`, async () => {
    await withDrafts(async (url) => {
      const { browser, page } = await open(url, engine);
      try {
        await lay(page);
        await carry(page);
        const arranged = await arrange(page);
        await bySender(page, url);
        if (screenshots)
          await page.screenshot({ path: join(screenshots, `bench-${engine.name()}.png`) });

        // After a reload the card stands there, and the workbench is as it was left.
        await page.reload();
        await view(page, 'Workbench').click();
        await head(page, draftA).waitFor();
        await thing(page, notes).waitFor();
        await still(page);
        await same(page, arranged);

        // The answered question is gone; what was laid beside it stays.
        await part(page, 'Question')
          .getByRole('button', { name: /^B Draft B/ })
          .click();
        await head(page, draftA).waitFor({ state: 'detached' });
        await thing(page, notes).waitFor();
        expect((await answersRead(url)).map(({ kind }) => kind)).toEqual(['answer']);
        await key(page, `Take ${notes} off the workbench`).click();
        await page.getByText('The workbench is clear.').waitFor();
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
