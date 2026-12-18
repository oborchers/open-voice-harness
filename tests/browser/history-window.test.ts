import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const entries = 130;
const layouts = [
  { name: '390x844', width: 390, height: 844, mobile: true },
  { name: '1440x900', width: 1440, height: 900, mobile: false },
];

function start() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-window-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ cwd, home, port: 0 }, { live: () => new FakeLive() });
  const id = runtime.store.conversations.selected(cwd)!;
  for (let index = 1; index <= entries; index++)
    runtime.store.transcript(id, {
      role: index % 2 ? 'user' : 'assistant',
      origin: 'typed',
      hearing: 'received',
      text: `Entry ${index}. ${index === 9 ? 'The needle is here. ' : ''}${'A line that fills the transcript. '.repeat(4)}`,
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

const viewport = (page: Page) => page.locator('.fade-top');
const top = (page: Page, text: string) =>
  page
    .getByText(text)
    .first()
    .evaluate((node) => node.getBoundingClientRect().top);

async function shot(page: Page, name: string) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, name) });
}

async function check(scheme: 'light' | 'dark', layout: (typeof layouts)[number]) {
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
    await page.goto(new URL(f.path, f.runtime.url).href);

    // One read opens the conversation, with the newest 50 entries.
    await page.getByText('Entry 130.').waitFor();
    await page.getByText('Earlier messages', { exact: true }).waitFor();
    await page.waitForTimeout(500);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain('latest=true');
    expect(await page.getByText('Entry 81.').count()).toBe(1);
    expect(await page.getByText('Entry 80.').count()).toBe(0);
    await shot(page, `window-open-${layout.name}-${scheme}.png`);

    // Scrolling up loads the next 50 and keeps the message that was being read in place.
    await viewport(page).evaluate((element) => {
      element.scrollTop = 120;
    });
    const before = await top(page, 'Entry 83.');
    await page.getByText('Entry 80.').waitFor({ state: 'attached' });
    await page.waitForFunction(
      () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
    expect(Math.abs((await top(page, 'Entry 83.')) - before)).toBeLessThanOrEqual(1);
    expect(reads).toHaveLength(2);
    expect(reads[1]).toContain('before=');
    await shot(page, `window-older-${layout.name}-${scheme}.png`);

    // The button loads the rest, and disappears with the first entry.
    await page.getByRole('button', { name: 'Earlier messages' }).click();
    await page.getByText('Entry 1.').first().waitFor({ state: 'attached' });
    await page.getByRole('button', { name: 'Earlier messages' }).waitFor({ state: 'detached' });
    expect(reads).toHaveLength(3);
  } finally {
    await browser.close();
    f.close();
  }
}

async function searchHit(layout: (typeof layouts)[number]) {
  const f = start();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: layout.width, height: layout.height },
    });
    page.setDefaultTimeout(7500);
    const reads: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === f.api) reads.push(url.search);
    });
    await page.goto(new URL(f.path, f.runtime.url).href);
    await page.getByText('Entry 130.').waitFor();
    if (layout.mobile) await page.getByRole('button', { name: 'Show conversations' }).click();
    await page.getByRole('searchbox', { name: 'Search conversations' }).fill('needle');
    await page.getByRole('region', { name: 'Search results' }).getByRole('button').first().click();

    // The hit loads its own place and neither older nor newer entries before it is needed.
    const hit = page.getByRole('log').getByText('The needle is here.');
    await hit.waitFor();
    expect(reads.at(-1)).toContain('around=');
    expect(await page.getByText('Entry 130.').count()).toBe(0);
    await page.getByRole('button', { name: 'Newer messages' }).waitFor();
    await shot(page, `window-search-${layout.name}.png`);

    // Newer entries load on request, and the latest ones in one step.
    await page.getByRole('button', { name: 'Newer messages' }).click();
    await page.getByText('Entry 60.').waitFor({ state: 'attached' });
    await page.getByRole('button', { name: 'Latest messages' }).click();
    await page.getByText('Entry 130.').waitFor();
    expect(await page.getByRole('log').getByText('The needle is here.').count()).toBe(0);
  } finally {
    await browser.close();
    f.close();
  }
}

test.each(
  layouts.flatMap((layout) =>
    (['light', 'dark'] as const).map((scheme) => [scheme, layout] as const),
  ),
)(
  'a long conversation opens on its newest entries and loads older ones in place (%s, %o)',
  (scheme, layout) => check(scheme, layout),
  60000,
);

test.each(layouts)(
  'a search hit loads the entries around it (%o)',
  (layout) => searchHit(layout),
  60000,
);
