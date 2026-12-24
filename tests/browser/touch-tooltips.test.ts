import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeLive } from '@ovh/live';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';
import { fixtureSdpAnswer } from '../fixtures/rtc-provider';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="webrtc"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="text-route-2026"
api_key="env:OPENAI_API_KEY"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const tips = (page: Page) => page.locator('[data-radix-popper-content-wrapper]');
const entry = (page: Page) =>
  page.locator('main > header').getByRole('button', { name: 'Full screen call' });

function microphone() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

async function withCall(touch: boolean, run: (page: Page) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-touch-tooltips-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    {
      live: () => new FakeLive(fixtureSdpAnswer),
      liveModelGet: () => Promise.resolve({ data: [] }),
    },
  );
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
      ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}),
    });
    await localMediaPeer(context);
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await page.addInitScript(microphone);
    await page.goto('/');
    const start = page.getByRole('button', { name: 'Start conversation', exact: true });
    await (touch ? start.tap() : start.click());
    await entry(page).waitFor();
    await run(page);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

test('on a touch screen no tooltip stays after leaving the full screen call', async () => {
  await withCall(true, async (page) => {
    await entry(page).tap();
    const full = page.getByRole('region', { name: 'Full screen call' });
    await full.waitFor();
    await full.getByRole('button', { name: 'Back to conversation' }).tap();
    await full.waitFor({ state: 'detached' });
    // Focus returns to the header button; the tooltip waits 300 ms before it would show.
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === 'Full screen call',
    );
    await page.waitForTimeout(700);
    if (screenshots) await page.screenshot({ path: join(screenshots, 'fullscreen-390x844.png') });
    expect(await tips(page).count()).toBe(0);
  });
}, 60_000);

test('on a touch screen no tooltip stays after a menu closes and returns focus', async () => {
  await withCall(true, async (page) => {
    const more = page.locator('main > header').getByRole('button', { name: /^More/ });
    await more.tap();
    await page.getByRole('menu').waitFor();
    // The first tap right after opening can be taken as part of the opening gesture.
    for (let i = 0; i < 4 && (await page.getByRole('menu').count()) > 0; i += 1) {
      await page.waitForTimeout(300);
      await page.touchscreen.tap(20, 600);
    }
    await page.getByRole('menu').waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'More');
    await page.waitForTimeout(700);
    if (screenshots) await page.screenshot({ path: join(screenshots, 'menu-390x844.png') });
    expect(await tips(page).count()).toBe(0);
  });
}, 60_000);

test('after a touch the keyboard shows tooltips again', async () => {
  await withCall(true, async (page) => {
    await page.getByRole('button', { name: 'Mute microphone', exact: true }).first().tap();
    await page.keyboard.press('Tab');
    for (let i = 0; i < 30 && (await tips(page).count()) === 0; i += 1) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(400);
    }
    expect(await tips(page).count()).toBeGreaterThan(0);
  });
}, 60_000);

test('with a keyboard the tooltip still shows on focus', async () => {
  await withCall(false, async (page) => {
    await page.keyboard.press('Tab');
    for (let i = 0; i < 30 && (await tips(page).count()) === 0; i += 1) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(400);
    }
    expect(await tips(page).count()).toBeGreaterThan(0);
  });
}, 60_000);
