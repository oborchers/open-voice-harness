import { test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import type { LiveSocketFactory } from '@ovh/core/contracts';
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
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        return true;
      },
      close: () => events.closed(),
    };
  },
};
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const sizes = [
  { width: 390, height: 844, effort: 'High' },
  { width: 1440, height: 900, effort: 'Low' },
];
const choice = { name: 'Model and reasoning' } as const;

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

test('the start page shows the next call choice, saves a change and still starts with one tap', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-next-call-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    for (const size of sizes) {
      const tag = `${size.width}x${size.height}`;
      const page = await browser.newPage({ baseURL: runtime.url, viewport: size });
      await localMediaPeer(page);
      page.setDefaultTimeout(7500);
      await page.addInitScript(simulatedMicrophone);
      await page.goto('/');
      const trigger = page.getByRole('button', choice);
      await trigger.waitFor();
      await shot(page, `start-${tag}.png`);
      await trigger.click();
      await page.getByText('Applies to the next call', { exact: true }).waitFor();
      await shot(page, `start-open-${tag}.png`);
      await page.getByRole('combobox', { name: 'Thinking' }).click();
      await page.getByRole('option', { name: size.effort, exact: true }).click();
      await page.getByRole('button', choice).filter({ hasText: size.effort }).waitFor();
      await shot(page, `start-changed-${tag}.png`);
      await page.keyboard.press('Escape');
      await page.reload();
      await page.getByRole('button', choice).filter({ hasText: size.effort }).waitFor();
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByText('Listening', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'End call' }).click();
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      await shot(page, `resume-${tag}.png`);
      await page.getByRole('button', choice).click();
      await page.getByRole('button', { name: 'Show call settings' }).click();
      await page
        .getByRole('combobox', { name: 'Thinking' })
        .filter({ hasText: size.effort })
        .waitFor();
      await page.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
