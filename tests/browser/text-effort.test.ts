import { expect, test } from 'bun:test';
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
const sizes = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

test('a reasoning effort chosen under Messages survives a reload and reaches the next reply', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-effort-'));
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
      liveModelGet: () => Promise.resolve({ data: [] }),
    },
  );
  const browser = await chromium.launch();
  try {
    for (const size of sizes) {
      const tag = `${size.width}x${size.height}`;
      const page = await browser.newPage({ baseURL: runtime.url, viewport: size });
      await localMediaPeer(page);
      page.setDefaultTimeout(7500);
      await page.goto('/');
      await page.getByRole('textbox', { name: 'Message' }).fill(`First message ${tag}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('log').getByText(`First message ${tag}`).waitFor();
      await page.getByRole('button', { name: 'Model and reasoning' }).click();
      await page.getByText('Thinking', { exact: true }).waitFor();
      await shot(page, `effort-default-${tag}.png`);
      await page.getByRole('combobox', { name: 'Text thinking' }).click();
      await page.getByRole('option', { name: 'Low', exact: true }).click();
      await page
        .getByRole('combobox', { name: 'Text thinking' })
        .filter({ hasText: 'Low' })
        .waitFor();
      await shot(page, `effort-low-${tag}.png`);
      await page.keyboard.press('Escape');
      await page.reload();
      await page.getByRole('button', { name: 'Model and reasoning' }).click();
      await page
        .getByRole('combobox', { name: 'Text thinking' })
        .filter({ hasText: 'Low' })
        .waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('textbox', { name: 'Message' }).fill(`Second message ${tag}`);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.getByRole('log').getByText(`Second message ${tag}`).waitFor();
      const deadline = Date.now() + 7500;
      while (peer.requests.length < 2 * (sizes.indexOf(size) + 1) && Date.now() < deadline)
        await page.waitForTimeout(50);
      expect(peer.requests.at(-1)?.body['reasoning']).toEqual({ effort: 'low' });
      await page.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    peer.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
