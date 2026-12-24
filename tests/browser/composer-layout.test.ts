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
transport="webrtc"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="a-very-long-unbroken-model-identifier-for-the-text-route-2026"
api_key="env:OPENAI_API_KEY"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const sizes = [
  { width: 390, height: 844 },
  { width: 390, height: 420 },
  { width: 844, height: 390 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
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

const box = async (page: Page, name: string) => {
  const found = page.getByRole('button', { name, exact: true }).first();
  return (await found.boundingBox())!;
};

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

test('the composer is one row, send stays right at the end of the field and the target is readable', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-composer-'));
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
      const field = page.getByRole('textbox', { name: 'Message' });
      await field.fill('A long message that needs several lines in the narrow field. '.repeat(4));
      const frame = (await field
        .locator('xpath=ancestor::div[contains(@class,"rounded-")][1]')
        .boundingBox())!;
      const text = (await field.boundingBox())!;
      const send = await box(page, 'Send');
      const plus = await box(page, 'Add attachment');
      expect(text.width).toBeGreaterThan(frame.width - 4 * 44 - 24);
      expect(send.x + send.width).toBeGreaterThan(frame.x + frame.width - 16);
      expect(send.x).toBeGreaterThan(plus.x);
      // Several lines: the field takes the width and the keys wait in a row below it.
      expect(text.width).toBeGreaterThan(frame.width - 24);
      expect(send.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
      expect(plus.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
      await shot(page, `home-long-${tag}.png`);
      const tall = (await field.boundingBox())!;
      await field.fill('Hi');
      const oneLine = (await field.boundingBox())!;
      expect(oneLine.height).toBeLessThan(60);
      expect(tall.height).toBeGreaterThan(oneLine.height + 20);
      const short = await box(page, 'Send');
      expect(short.x + short.width).toBeGreaterThan(frame.x + frame.width - 16);
      await field.fill('A long message that needs several lines in the narrow field. '.repeat(4));

      await page.getByRole('button', { name: 'Add attachment', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Files', exact: true }).waitFor();
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Model and reasoning' }).click();
      // Typed text goes to the text model, so Text is open and Call is one line.
      await page.getByRole('button', { name: 'Show call settings' }).waitFor();
      await page.getByRole('button', { name: 'Show call settings' }).click();
      await shot(page, `model-calls-${tag}.png`);
      await page.keyboard.press('Escape');

      await field.fill('');
      await page.getByRole('button', { name: 'Start call', exact: true }).click();
      await page.getByText('Listening', { exact: true }).waitFor();
      expect(await field.getAttribute('placeholder')).toBe('Write to the call');
      await shot(page, `call-typing-${tag}.png`);
      await page.getByRole('button', { name: 'Add attachment', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Show tasks', exact: true }).waitFor();
      await shot(page, `plus-menu-${tag}.png`);
      await page.keyboard.press('Escape');
      await page.locator('input[aria-label="Choose files"]').setInputFiles({
        name: 'note.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('hello'),
      });
      expect(await page.getByText('this message goes to the text model').count()).toBe(0);
      expect(await field.getAttribute('placeholder')).toBe('Message');
      const model = page.getByRole('button', { name: 'Model and reasoning' });
      expect(await model.innerText()).toContain('Text ·');
      expect((await box(page, 'Model and reasoning')).width).toBeLessThan(50);
      await shot(page, `call-image-${tag}.png`);
      await page.getByRole('button', { name: 'End call', exact: true }).click();
      // A draft keeps the field's one action as Send; the phone key returns when it is empty.
      await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Remove note.txt' }).click();
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      await page.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
