import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { BrowserType, Page } from 'playwright';
import { chromium, webkit } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile]
prompt = "New conversation button fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
[profile.summary]
enabled = false
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];

const header = (page: Page) => page.locator('main > header');
const named = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const inHeader = (page: Page) =>
  header(page).getByRole('button', { name: 'New conversation', exact: true });
const field = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const box = (page: Page, name: string) => named(page, name).boundingBox();
const logo = (page: Page) =>
  header(page).getByRole('img', { name: 'Open Voice Harness' }).boundingBox();
/** Everything in the header that must not move when a call takes the place of the plus. */
const fixed = async (page: Page) => ({
  list: await box(page, 'Show conversations'),
  logo: await logo(page),
  height: (await header(page).boundingBox())!.height,
});

/** Holds the call at "Connecting…", then compares it and the running call with the header before. */
async function callKeepsHeader(page: Page, during: () => Promise<void> = async () => {}) {
  await inHeader(page).waitFor();
  const before = await fixed(page);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/resume', async (route) => {
    await held;
    await route.continue();
  });
  await named(page, 'Start call').tap();
  await header(page).getByText('Connecting…').waitFor();
  expect(await inHeader(page).count()).toBe(0);
  expect(await fixed(page)).toEqual(before);
  release();
  await header(page).getByLabel('Call duration').waitFor();
  await page.unroute('**/resume');
  expect(await inHeader(page).count()).toBe(0);
  expect(await fixed(page)).toEqual(before);
  await during();
  await named(page, 'End call').tap();
  await inHeader(page).waitFor();
}

async function shot(page: Page, name: string) {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(screenshots, `${name}-${colorScheme}.png`) });
  }
}

/** Both ways start a new conversation and keep what was typed with the one left behind. */
async function leave(page: Page, how: 'header' | 'side bar') {
  await field(page).fill('Words not sent yet');
  if (how === 'header') await inHeader(page).tap();
  else {
    await named(page, 'Show conversations').tap();
    await named(page, 'New conversation').tap();
  }
  await named(page, 'Start conversation').waitFor();
  expect(new URL(page.url()).pathname).toBe('/');
  expect(await inHeader(page).count()).toBe(0);
  expect(await field(page).inputValue()).toBe('');
  expect(await named(page, 'End call').count()).toBe(0);
  await page.goBack();
  await inHeader(page).waitFor();
  expect(await field(page).inputValue()).toBe('Words not sent yet');
  await field(page).fill('');
}

async function check(engine: BrowserType) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-new-conversation-')));
  writeFileSync(join(cwd, 'config.toml'), config);
  const live = provider();
  const runtime = startTestRuntime({ home: cwd, cwd, port: 0 }, { liveSockets: live.factory });
  const id = runtime.store.conversations.selected(cwd)!;
  runtime.store.transcript(id, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    responseId: 'turn-1',
    text: 'Plan the week with me.',
  });
  const browser = await engine.launch();
  const page = await browser.newPage({
    baseURL: runtime.url,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    page.setDefaultTimeout(7500);
    await localMediaPeer(page);
    await page.addInitScript(() => {
      // WebKit drops a property set on `navigator.mediaDevices` itself.
      MediaDevices.prototype.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await page.goto('/');
    await named(page, 'Start conversation').waitFor();
    await named(page, 'Show conversations').waitFor();
    expect(await inHeader(page).count()).toBe(0);
    await page.goto(`/c/${conversationId(id)}`);
    await page.getByRole('log').getByText('Plan the week with me.').waitFor();
    await shot(page, `${engine.name()}-conversation`);
    await inHeader(page).waitFor();
    const list = await box(page, 'Show conversations');
    const plus = (await inHeader(page).boundingBox())!;
    expect([plus.width, plus.height]).toEqual([list!.width, list!.height]);
    expect(plus.x).toBe(list!.x + list!.width);

    await leave(page, 'header');
    await leave(page, 'side bar');

    await callKeepsHeader(page, async () => {
      await shot(page, `${engine.name()}-call`);
      // A second device sees the time of this call, so it has no plus either.
      const other = await browser.newPage({
        baseURL: runtime.url,
        viewport: { width: 390, height: 844 },
      });
      await other.goto(page.url());
      await header(other).getByLabel('Call duration').waitFor();
      expect(await inHeader(other).count()).toBe(0);
      await other.close();
    });

    // A link to a conversation that is gone opens none.
    await page.goto(`/c/${conversationId(id).slice(0, -4)}ZZZZ`);
    await named(page, 'Show conversations').waitFor();
    await page.getByRole('heading', { name: /conversation/i }).waitFor();
    expect(await inHeader(page).count()).toBe(0);
    await page.goto(`/c/${conversationId(id)}`);

    // An open side bar has the action already.
    await page.setViewportSize({ width: 1440, height: 900 });
    await named(page, 'Hide conversations').waitFor();
    expect(await inHeader(page).count()).toBe(0);
    await named(page, 'Hide conversations').tap();
    await callKeepsHeader(page);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

for (const engine of [chromium, webkit])
  test(
    `the header starts a new conversation without a call in ${engine.name()}`,
    () => check(engine),
    60_000,
  );
