import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { responsesPeer } from '../integration/responses-peer';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
`;
/** A provider that accepts every session, so the page is ready without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send: () => true,
      close: () => events.closed(),
    };
  },
};
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const choice = { name: 'Model and reasoning' } as const;

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

async function box(page: Page) {
  const panel = page.getByRole('dialog', choice);
  const rect = await panel.boundingBox();
  if (!rect) throw new Error('The model panel has no box.');
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/** The panel opens in its final size and place, and the answers only fill in what was a placeholder. */
test('the model panel keeps its box between opening and the catalog answer', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-panel-skeleton-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    {
      liveSockets: providers,
      liveModelGet: () =>
        Promise.resolve({
          data: ['gpt-6-luna', 'gpt-6-sol', 'gpt-live-1.1'].map((id) => ({ id })),
        }),
    },
  );
  const browser = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({
        baseURL: runtime.url,
        viewport: { width: 390, height: 844 },
        colorScheme: scheme,
      });
      await localMediaPeer(page);
      page.setDefaultTimeout(7500);
      let release = () => {};
      let held = false;
      let answered = false;
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (url.pathname === '/v1/settings/live' && url.search === '' && held) answered = true;
      });
      const gate = new Promise<void>((resolve) => (release = resolve));
      // Only the catalog read of an opened panel waits. The first page load stays fast.
      await page.route('**/v1/settings/live', async (route) => {
        held = true;
        await gate;
        await route.continue();
      });
      await page.goto('/');
      const trigger = page.getByRole('button', choice);
      await trigger.waitFor();
      await trigger.click();
      await page.getByRole('dialog', choice).waitFor();
      while (!held) await page.waitForTimeout(25);
      const loading = await box(page);
      await shot(page, `loading-${scheme}.png`);
      release();
      await page.getByRole('combobox', { name: 'Thinking' }).waitFor();
      while (!answered) await page.waitForTimeout(25);
      await page.waitForTimeout(400);
      const ready = await box(page);
      await shot(page, `ready-${scheme}.png`);
      expect(ready).toEqual(loading);
      await page.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);

/** The same holds in a conversation, where the text choice is a second read that may arrive later. */
test('the model panel keeps its box while the conversation text choice loads', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-panel-skeleton-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const peer = responsesPeer();
  peer.release();
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    {
      liveSockets: providers,
      textModelHttp: (_url, init) => fetch(`${peer.url}/responses`, init),
      liveModelGet: () =>
        Promise.resolve({ data: ['gpt-6-luna', 'gpt-6-sol'].map((id) => ({ id })) }),
    },
  );
  const browser = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({
        baseURL: runtime.url,
        viewport: { width: 390, height: 844 },
        colorScheme: scheme,
      });
      await localMediaPeer(page);
      page.setDefaultTimeout(7500);
      await page.goto('/');
      await page.getByRole('textbox', { name: 'Message' }).fill(`First message ${scheme}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('log').getByText(`First message ${scheme}`).waitFor();
      let release = () => {};
      let held = false;
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route('**/text-model', async (route) => {
        held = true;
        await gate;
        await route.continue();
      });
      await page.reload();
      await page.getByRole('button', choice).click();
      await page.getByRole('dialog', choice).waitFor();
      while (!held) await page.waitForTimeout(25);
      const loading = await box(page);
      await shot(page, `conversation-loading-${scheme}.png`);
      release();
      await page
        .getByRole('combobox', { name: 'Text thinking' })
        .filter({ hasText: /\w/ })
        .waitFor();
      await page.waitForTimeout(400);
      const ready = await box(page);
      await shot(page, `conversation-ready-${scheme}.png`);
      expect(ready).toEqual(loading);
      await page.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    peer.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
