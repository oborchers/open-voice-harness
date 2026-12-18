import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
/** The conversation holds 200 entries. The newest 50 are 151 to 200, and the needle lies far above. */
const total = 200;
const needle = 70;
const layouts = [
  { name: '390x844', width: 390, height: 844, mobile: true },
  { name: '1440x900', width: 1440, height: 900, mobile: false },
];
const schemes = ['light', 'dark'] as const;
const variants = layouts.flatMap((layout) => schemes.map((scheme) => [scheme, layout] as const));

function start() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-window-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ cwd, home, port: 0 }, { live: () => new FakeLive() });
  const id = runtime.store.conversations.selected(cwd)!;
  for (let index = 1; index <= total; index++)
    runtime.store.transcript(id, {
      role: index % 2 ? 'user' : 'assistant',
      origin: 'typed',
      hearing: 'received',
      text: `Entry ${index}. ${index === needle ? 'The needle is here. ' : ''}${'A line that fills the transcript. '.repeat(4)}`,
    });
  return {
    runtime,
    path: `/c/${conversationId(id)}`,
    api: `/v1/conversations/${conversationId(id)}`,
    close: () => {
      runtime.close();
      rmSync(cwd, { force: true, recursive: true });
    },
  };
}

type Layout = (typeof layouts)[number];
const viewport = (page: Page) => page.locator('.fade-top');
const log = (page: Page) => page.getByRole('log');
const top = (page: Page, text: string) =>
  page
    .getByText(text)
    .first()
    .evaluate((node) => node.getBoundingClientRect().top);
const settle = (page: Page) =>
  page.waitForFunction(
    () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
  );

async function shot(page: Page, name: string) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name) });
}

async function session(
  scheme: 'light' | 'dark',
  layout: Layout,
  run: (page: Page, f: ReturnType<typeof start>, reads: string[]) => Promise<void>,
) {
  const f = start();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: layout.width, height: layout.height },
      colorScheme: scheme,
      isMobile: layout.mobile,
      hasTouch: layout.mobile,
    });
    page.setDefaultTimeout(7500);
    const reads: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === f.api) reads.push(url.search);
    });
    await run(page, f, reads);
  } finally {
    await browser.close();
    f.close();
  }
}

const open = (page: Page, f: ReturnType<typeof start>) =>
  page.goto(new URL(f.path, f.runtime.url).href);

test.each(variants)(
  'a long conversation opens on its newest entries and loads older ones in place (%s, %o)',
  (scheme, layout) =>
    session(scheme, layout, async (page, f, reads) => {
      await open(page, f);
      // One read opens the conversation, with the newest 50 entries.
      await page.getByText('Entry 200.').waitFor();
      await page.getByRole('button', { name: 'Earlier messages' }).waitFor();
      await page.waitForTimeout(500);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toContain('latest=true');
      expect(await log(page).getByText('Entry 151.').count()).toBe(1);
      expect(await log(page).getByText('Entry 150.').count()).toBe(0);
      await shot(page, `window-open-${layout.name}-${scheme}.png`);

      // Scrolling up loads the next 50 and keeps the message that was being read in place.
      await viewport(page).evaluate((element) => {
        element.scrollTop = 120;
      });
      const before = await top(page, 'Entry 153.');
      await log(page).getByText('Entry 150.').waitFor({ state: 'attached' });
      await settle(page);
      expect(Math.abs((await top(page, 'Entry 153.')) - before)).toBeLessThanOrEqual(1);
      expect(reads).toHaveLength(2);
      expect(reads[1]).toContain('before=151');
      await shot(page, `window-older-${layout.name}-${scheme}.png`);

      // Reading on upward loads the next 50 each time, until the first entry.
      for (const next of [51, 1]) {
        await viewport(page).evaluate((element) => {
          element.scrollTop = 0;
        });
        await log(page).getByText(`Entry ${next}.`).first().waitFor({ state: 'attached' });
        await settle(page);
      }
      await page.getByRole('button', { name: 'Earlier messages' }).waitFor({ state: 'detached' });
      expect(reads).toHaveLength(4);
    }),
  60000,
);

test.each(variants)(
  'a search hit loads the entries around it, and newer ones on request (%s, %o)',
  (scheme, layout) =>
    session(scheme, layout, async (page, f, reads) => {
      await open(page, f);
      await page.getByText('Entry 200.').waitFor();
      if (layout.mobile) await page.getByRole('button', { name: 'Show conversations' }).click();
      await page.getByRole('searchbox', { name: 'Search conversations' }).fill('needle');
      await page
        .getByRole('region', { name: 'Search results' })
        .getByRole('button')
        .first()
        .click();

      // The hit loads its own place. Nothing before or after it is read yet.
      await log(page).getByText('The needle is here.').waitFor();
      expect(reads.at(-1)).toContain(`around=${needle}`);
      expect(await log(page).getByText('Entry 200.').count()).toBe(0);
      await viewport(page).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await page.getByRole('button', { name: 'Newer messages' }).waitFor();
      await shot(page, `window-newer-${layout.name}-${scheme}.png`);

      // Newer entries load on request, and the latest ones in one step.
      await page.getByRole('button', { name: 'Newer messages' }).click();
      await log(page).getByText('Entry 120.').waitFor({ state: 'attached' });
      await page.getByRole('button', { name: 'Latest messages' }).click();
      await log(page).getByText('Entry 200.').waitFor();
      expect(await log(page).getByText('The needle is here.').count()).toBe(0);
    }),
  60000,
);

test.each(variants)(
  'loading and a failed read of older entries keep the place and offer one retry (%s, %o)',
  (scheme, layout) =>
    session(scheme, layout, async (page, f) => {
      let mode: 'slow' | 'fail' | 'pass' = 'slow';
      await page.route(`**${f.api}?*before=*`, async (route) => {
        if (mode === 'slow') {
          await new Promise((done) => setTimeout(done, 1500));
          return route.continue();
        }
        return mode === 'fail' ? route.abort() : route.continue();
      });
      await open(page, f);
      await page.getByText('Entry 200.').waitFor();
      await viewport(page).evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.getByRole('button', { name: 'Loading earlier messages…' }).waitFor();
      await shot(page, `window-loading-${layout.name}-${scheme}.png`);
      await log(page).getByText('Entry 150.').waitFor({ state: 'attached' });

      mode = 'fail';
      await viewport(page).evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.getByText('Couldn’t load earlier messages.').waitFor();
      await shot(page, `window-failed-${layout.name}-${scheme}.png`);
      expect(await log(page).getByText('Entry 200.').count()).toBe(1);
      mode = 'pass';
      await page.getByRole('button', { name: 'Try again' }).click();
      await log(page).getByText('Entry 100.').waitFor({ state: 'attached' });
      expect(await page.getByText('Couldn’t load earlier messages.').count()).toBe(0);
    }),
  60000,
);
