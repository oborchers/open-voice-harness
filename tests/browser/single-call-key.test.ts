import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="a-very-long-unbroken-model-identifier-for-the-text-route-2026"
api_key="env:OPENAI_API_KEY"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const sizes = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

/** A provider that accepts every session, so a call can start without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string; setup?: object };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        if (frame.setup)
          queueMicrotask(() => events.message(JSON.stringify({ setupComplete: {} })));
        return true;
      },
      close: () => events.closed(),
    };
  },
};

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () => {
    const context = new AudioContext();
    return Promise.resolve(context.createMediaStreamDestination().stream);
  };
}

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

test('a conversation without a call offers one start key, in the field', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-single-call-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    for (const colorScheme of ['light', 'dark'] as const)
      for (const size of sizes) {
        const tag = `${colorScheme}-${size.width}x${size.height}`;
        const page = await browser.newPage({ baseURL: runtime.url, viewport: size, colorScheme });
        await localMediaPeer(page);
        page.setDefaultTimeout(7500);
        await page.addInitScript(simulatedMicrophone);
        await page.goto('/');
        await page.getByRole('button', { name: 'Start conversation', exact: true }).waitFor();
        await shot(page, `home-${tag}.png`);
        await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
        await page.getByText('Listening', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'End call', exact: true }).click();
        const key = page.getByRole('button', { name: 'Start call', exact: true });
        await key.waitFor();
        expect(await page.getByRole('button', { name: /resume conversation/i }).count()).toBe(0);
        expect(await key.count()).toBe(1);
        const field = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
        const found = (await key.boundingBox())!;
        expect(found.y).toBeGreaterThan(field.y - 8);
        expect(found.y + found.height).toBeLessThan(field.y + field.height + 16);
        expect(found.x).toBeGreaterThan(field.x + field.width - 8);
        expect(await key.isEnabled()).toBe(true);
        await shot(page, `conversation-${tag}.png`);
        await key.click();
        await page.getByText('Listening', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'End call', exact: true }).click();
        await key.waitFor();
        // Leaving sends a finish that still waits. Closing an automated page tells it nothing.
        await page.goto('about:blank');
        await page.close();
      }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 90_000);
