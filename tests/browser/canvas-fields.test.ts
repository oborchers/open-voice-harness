/** The canvas seen from afar: windows that never lie on one another, rides and drags. */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium, webkit } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { answersRead, askDrafts, askMany, askRich, askWeek } from './canvas-fixture';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];

async function withCanvas(
  ask: (url: string) => Promise<void>,
  run: (url: string) => Promise<void>,
) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-fields-'));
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
    await ask(runtime.url);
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

interface Screen {
  width?: number;
  height?: number;
  scheme?: 'light' | 'dark';
}

async function open(url: string, engine: typeof chromium, screen: Screen = {}) {
  const { width = 1440, height = 900, scheme = 'light' } = screen;
  const browser = await engine.launch();
  const page = await browser.newPage({
    baseURL: url,
    viewport: { width, height },
    colorScheme: scheme,
  });
  page.setDefaultTimeout(7500);
  await page.addInitScript(countLoads);
  await page.goto('/');
  await page.waitForURL('**/canvas');
  await distance(page, 'Overview').and(page.locator(':enabled')).waitFor();
  return { browser, page };
}

const distance = (page: Page, name: string) =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true });
/** A line of the sidebar, which says how far the overview looks. */
const line = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Overview' })
    .getByRole('button', { name: new RegExp(`^${name} ?\\d*$`) });
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const tiles = (page: Page) => page.getByRole('region', { name: 'Fields' }).locator('[data-tile]');

/** Waits until the camera has arrived. */
const still = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().every((run) => run.playState !== 'running'));

async function ride(page: Page, name: string) {
  await distance(page, name).click();
  await still(page);
}

/** The windows as they are drawn: their box and the size of their head text on the screen. */
const drawn = (page: Page) =>
  tiles(page).evaluateAll((all) =>
    all.map((tile) => {
      const element = tile as HTMLElement;
      const box = element.getBoundingClientRect();
      const head = element.parentElement!.querySelector<HTMLElement>('.win-head')!;
      const scale = head.getBoundingClientRect().width / head.offsetWidth;
      return {
        id: element.dataset['tile']!,
        x: box.x,
        y: box.y,
        right: box.right,
        bottom: box.bottom,
        text: parseFloat(getComputedStyle(head).fontSize) * scale,
      };
    }),
  );

async function assertReadable(page: Page, count: number) {
  const all = await drawn(page);
  expect(all).toHaveLength(count);
  const stage = (await page.locator('[data-stage]').boundingBox())!;
  for (const [at, one] of all.entries()) {
    expect(one.text).toBeGreaterThanOrEqual(11.9);
    expect(one.x).toBeGreaterThanOrEqual(stage.x);
    expect(one.right).toBeLessThanOrEqual(stage.x + stage.width + 1);
    expect(one.bottom).toBeLessThanOrEqual(stage.y + stage.height + 1);
    for (const other of all.slice(at + 1))
      expect(
        one.x < other.right - 0.5 &&
          other.x < one.right - 0.5 &&
          one.y < other.bottom - 0.5 &&
          other.y < one.bottom - 0.5,
      ).toBe(false);
  }
}

/**
 * Holds the ride half way and says how far the card is from the tile that it belongs to: both
 * layers move together, also on the way back.
 */
const apart = (page: Page, number: number) =>
  page.evaluate((found) => {
    const rides = document.getAnimations();
    for (const ride of rides) {
      ride.pause();
      ride.currentTime = 100;
    }
    const layer = document.querySelector('[data-stage] > .ride')!.getBoundingClientRect();
    const tile = document
      .querySelector(`[data-tile][aria-label^="No. ${found},"]`)!
      .parentElement!.getBoundingClientRect();
    for (const ride of rides) ride.play();
    return {
      running: rides.length,
      centre: Math.abs(layer.x + layer.width / 2 - (tile.x + tile.width / 2)),
      width: Math.abs(layer.width - tile.width),
    };
  }, number);

/** The longest time between two frames while the camera rides, in milliseconds. */
const longestFrame = (page: Page, name: string) =>
  page.evaluate(
    (label) =>
      new Promise<number>((resolve) => {
        const buttons = document.querySelectorAll(
          '[role="group"][aria-label="View"] button, nav[aria-label="Overview"] button',
        );
        const named = (one: Element) => one.querySelector('span')?.textContent ?? one.textContent;
        const target = [...buttons].find((one) => named(one) === label) as HTMLElement;
        let longest = 0;
        let last = 0;
        let end = 0;
        const tick = (now: number) => {
          if (last) longest = Math.max(longest, now - last);
          else end = now + 600;
          if (!last) target.click();
          last = now;
          if (now < end) requestAnimationFrame(tick);
          else resolve(longest);
        };
        requestAnimationFrame(tick);
      }),
    name,
  );

for (const engine of [chromium, webkit])
  test(`forty things lie readable and apart, and rides turn back cleanly, in ${engine.name()}`, async () => {
    await withCanvas(askMany, async (url) => {
      const { browser, page } = await open(url, engine);
      try {
        await ride(page, 'Overview');
        await assertReadable(page, 40);
        const before = await drawn(page);

        // Turned back before it arrived, the ride stays in one piece and ends where it was asked
        // to end. The most urgent question, number 1, is the card.
        await distance(page, 'Card').click();
        await distance(page, 'Overview').click();
        const half = await apart(page, 1);
        expect(half.running).toBeGreaterThan(0);
        expect(half.centre).toBeLessThan(3);
        expect(half.width).toBeLessThan(3);
        await line(page, 'Private').click();
        await line(page, 'Everything').click();
        await still(page);
        for (const [at, one] of (await drawn(page)).entries())
          expect(Math.abs(one.x - before[at]!.x) + Math.abs(one.y - before[at]!.y)).toBeLessThan(
            0.1,
          );

        const frames: number[] = [];
        for (const name of ['Card', 'Overview', 'Private', 'Card', 'Overview', 'Everything']) {
          frames.push(await longestFrame(page, name));
          await still(page);
        }
        const longest = Math.max(...frames);
        console.log(`Longest frame of a ride in ${engine.name()}: ${longest.toFixed(1)} ms`);
        // The number is for the report. A busy runner without a screen stutters for seconds.
        expect(longest).toBeLessThan(3000);
      } finally {
        await browser.close();
      }
    });
  }, 90_000);

for (const engine of [chromium, webkit])
  test(`twenty rides load no page anew, in ${engine.name()}`, async () => {
    await withCanvas(askDrafts, async (url) => {
      const { browser, page } = await open(url, engine);
      try {
        for (const title of ['draft-a.html', 'draft-b.html'])
          await page.frameLocator(`iframe[title="${title}"]`).locator('h1').waitFor();
        await page.getByLabel('Your words').fill('Take B');
        // Twenty changes of the distance, each one a ride, most of them turned back half way.
        const round = ['Workbench', 'Overview', 'Card', 'Overview', 'Card'];
        for (const name of [...round, ...round, ...round, ...round])
          await distance(page, name).click();
        await still(page);
        const loads = await page.evaluate(() => (window as unknown as { loads: object }).loads);
        // The still previews of the windows are frames of their own, and load once as well.
        expect(loads).toMatchObject({ 'draft-a.html': 1, 'draft-b.html': 1 });
        expect(new Set(Object.values(loads))).toEqual(new Set([1]));
        expect(await page.getByLabel('Your words').inputValue()).toBe('Take B');
      } finally {
        await browser.close();
      }
    });
  }, 90_000);

/** Where the canvas has each item, as a sender reads it. */
async function places(url: string) {
  const { items } = (await (await fetch(new URL('/v1/canvas', url))).json()) as {
    items: { number: number; views: { x: number; y: number }[] }[];
  };
  return new Map(items.map(({ number, views }) => [number, [views[0]!.x, views[0]!.y]]));
}

/** Waits for what the server is still taking in. */
async function until(done: () => Promise<boolean>) {
  for (let tries = 0; tries < 100; tries++) {
    if (await done()) return;
    await Bun.sleep(50);
  }
  throw new Error('The places of the canvas did not get there');
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const tileOf = (page: Page, number: number) =>
  page.getByRole('region', { name: 'Fields' }).getByRole('button', {
    name: new RegExp(`^No\\. ${number},`),
  });

for (const engine of [chromium, webkit])
  test(`a dragged tile trades its place within its topic, and Cmd Z takes it back, in ${engine.name()}`, async () => {
    await withCanvas(askMany, async (url) => {
      const { browser, page } = await open(url, engine);
      try {
        // Numbers 2 and 6 share a topic.
        await ride(page, 'Overview');
        const before = await places(url);
        const from = (await tileOf(page, 2).boundingBox())!;
        const to = (await tileOf(page, 6).boundingBox())!;
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
        await page.mouse.up();

        await until(async () => same((await places(url)).get(2), before.get(6)));
        expect((await places(url)).get(6)).toEqual(before.get(2));
        // The window is seen to stand where the other stood, and back again after the undo.
        await still(page);
        const swapped = (await tileOf(page, 2).boundingBox())!;
        expect(Math.abs(swapped.x - to.x) + Math.abs(swapped.y - from.y)).toBeGreaterThan(1);
        // The click that ends a drag opens no card.
        expect(await distance(page, 'Overview').getAttribute('aria-pressed')).toBe('true');

        await page.keyboard.press('ControlOrMeta+z');
        await until(async () => same([...(await places(url))], [...before]));
        await until(async () => {
          const back = (await tileOf(page, 2).boundingBox())!;
          return Math.abs(back.x - from.x) + Math.abs(back.y - from.y) < 1;
        });
      } finally {
        await browser.close();
      }
    });
  }, 90_000);

test('one area is walked through from afar and everything else stays where it lay', async () => {
  await withCanvas(askWeek, async (url) => {
    const { browser, page } = await open(url, chromium);
    try {
      await ride(page, 'Overview');
      await assertReadable(page, 18);
      const before = await drawn(page);
      await page.getByRole('button', { name: /^Family · / }).click();
      await key(page, 'Work through Family, 5').click();
      // Clicked before the ride to the area arrived, another card takes over, the first of the
      // family, number 13, and comes to lie on its window.
      await still(page);
      const card = await apart(page, 13);
      expect(card.centre).toBeLessThan(3);
      expect(card.width).toBeLessThan(3);
      for (let left = 5; left > 0; left--) {
        await page.getByRole('button', { name: `${left} left in Family` }).waitFor();
        await page.getByRole('button', { name: /^A Yes/ }).click();
      }
      await page.getByText('Family is done.').waitFor();
      expect(await answersRead(url)).toHaveLength(5);

      await ride(page, 'Overview');
      const after = await drawn(page);
      expect(after).toHaveLength(13);
      for (const one of after) {
        const was = before.find(({ id }) => id === one.id)!;
        expect(Math.abs(one.x - was.x) + Math.abs(one.y - was.y)).toBeLessThan(1);
      }
    } finally {
      await browser.close();
    }
  });
}, 90_000);

const kinds = ['img.win-picture', 'img.win-page', '.win-frame iframe', '.win-text', '.win-facts'];

test('a window shows what it holds, and a text of a conversation opens to be read', async () => {
  await withCanvas(askRich, async (url) => {
    const { browser, page } = await open(url, chromium, { width: 2560, height: 1067 });
    try {
      await ride(page, 'Overview');
      for (const kind of kinds)
        await page.getByRole('region', { name: 'Fields' }).locator(kind).first().waitFor();
      await page.getByRole('button', { name: /Notes from the call/ }).click();
      // The card names the text, and so does the frame around it.
      await page.getByRole('heading', { name: 'Notes from the call' }).first().waitFor();
      await key(page, 'Back to what waits').click();
      await page.getByRole('button', { name: /^A Book it/ }).waitFor();
      // A card with something to look at takes the width of the large screen.
      const card = await page.locator('.decision-card').evaluate((node) => {
        const title = node.querySelector('h2')!;
        const { height } = title.getBoundingClientRect();
        return {
          width: node.getBoundingClientRect().width,
          lines: Math.round(height / parseFloat(getComputedStyle(title).lineHeight)),
        };
      });
      expect(card.width).toBeGreaterThan(1900);
      expect(card.lines).toBeLessThanOrEqual(4);
    } finally {
      await browser.close();
    }
  });
}, 90_000);

/** Every distance on both large screens, light and dark. Only for a person to look at. */
test.skipIf(!screenshots)(
  'pictures of every distance',
  async () => {
    for (const [what, ask] of [
      ['week', askWeek],
      ['rich', askRich],
    ] as const)
      await withCanvas(ask, async (url) => {
        for (const engine of [chromium, webkit])
          for (const [width, height] of [
            [1440, 900],
            [2560, 1067],
          ] as const)
            for (const scheme of ['light', 'dark'] as const) {
              const { browser, page } = await open(url, engine, { width, height, scheme });
              const name = `${what}-${engine.name()}-${scheme}-${width}`;
              const shot = async (level: string) => {
                await still(page);
                await page.screenshot({ path: join(screenshots!, `${name}-${level}.png`) });
              };
              await shot('card');
              await distance(page, 'Workbench').click();
              await shot('workbench');
              await distance(page, 'Overview').click();
              await shot('all');
              await line(page, 'Business').click();
              await shot('area');
              await line(page, 'Trade fair').click();
              await shot('topic');
              await browser.close();
            }
      });
  },
  300_000,
);
