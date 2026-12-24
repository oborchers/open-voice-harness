import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.2"
transport = "webrtc"
responsesModel = "gpt-6-luna"
`;
const frames: string[] = [];
/** A provider that accepts every session and keeps what the call sent it. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        frames.push(raw);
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
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
const choice = { name: 'Model and reasoning' } as const;

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

async function shot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

async function germanPage(
  browser: Browser,
  url: string,
  viewport: { width: number; height: number },
  scheme: 'light' | 'dark',
) {
  const page = await browser.newPage({
    baseURL: url,
    viewport,
    colorScheme: scheme,
    reducedMotion: 'reduce',
  });
  await localMediaPeer(page);
  page.setDefaultTimeout(7500);
  await page.addInitScript(simulatedMicrophone);
  await page.goto('/');
  await page.getByRole('button', choice).waitFor();
  const saved = await page.evaluate(async () => {
    const response = await fetch('/v1/settings/live', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: 'de' }),
    });
    return response.status;
  });
  expect(saved).toBe(200);
  await page.reload();
  await page.getByRole('button', choice).click();
  await page.getByRole('combobox', { name: 'Voice', exact: true }).waitFor();
  return page;
}

test('the panel chooses voice and pause before the call, keeps them after a reload and sends them', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-voice-choices-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  const voice = { name: 'Voice', exact: true } as const;
  const pause = { name: 'Pause before replying', exact: true } as const;
  try {
    for (const size of sizes) {
      for (const scheme of ['light', 'dark'] as const) {
        const tag = `${size.width}x${size.height}-${scheme}`;
        const page = await germanPage(browser, runtime.url, size, scheme);
        await shot(page, `voice-panel-${tag}.png`);
        await page.getByRole('combobox', voice).click();
        await page.getByRole('option', { name: 'Juni', exact: true }).waitFor();
        await shot(page, `voice-list-${tag}.png`);
        const options = await page.getByRole('option').allTextContents();
        expect(options.indexOf('Juni')).toBeLessThan(options.indexOf('Halo · British'));
        await page.getByRole('option', { name: 'Nuri', exact: true }).click();
        await page.getByRole('combobox', pause).click();
        await page.getByRole('option', { name: 'Longer pause' }).click();
        await page.getByRole('combobox', pause).filter({ hasText: 'Longer pause' }).waitFor();
        await shot(page, `voice-nuri-longer-${tag}.png`);
        await page.getByRole('combobox', voice).click();
        await page.getByRole('option', { name: 'Juni', exact: true }).click();
        await page.getByRole('combobox', pause).click();
        await page.getByRole('option', { name: 'Shorter pause' }).click();
        await page.getByRole('combobox', voice).filter({ hasText: 'Juni · German' }).waitFor();
        await page.keyboard.press('Escape');
        await page.reload();
        await page.getByRole('button', choice).click();
        await page.getByRole('combobox', voice).filter({ hasText: 'Juni · German' }).waitFor();
        await page.getByRole('combobox', pause).filter({ hasText: 'Shorter pause' }).waitFor();
        await page.keyboard.press('Escape');
        frames.length = 0;
        await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
        await page.getByText('Listening', { exact: true }).waitFor();
        const start = frames.join('\n');
        expect(start).toContain('"voice":"juni"');
        expect(start).toContain('"speech_eagerness":"high"');
        await page.getByRole('button', { name: 'End call' }).click();
        await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
        // Back to the provider defaults so the next run starts clean.
        await page.getByRole('button', choice).click();
        await page.getByRole('button', { name: 'Show call settings' }).click();
        await page.getByRole('combobox', voice).click();
        await page.getByRole('option', { name: 'Default', exact: true }).click();
        await page.getByRole('combobox', pause).click();
        await page.getByRole('option', { name: 'Default (medium)' }).click();
        await page.getByRole('combobox', pause).filter({ hasText: 'Default' }).waitFor();
        await page.close();
      }
    }
    // A phone with the keyboard open: the panel scrolls and stays clear of the call key.
    const small = await germanPage(browser, runtime.url, { width: 390, height: 420 }, 'light');
    const panel = await small.getByRole('dialog', choice).boundingBox();
    const call = await small.getByRole('button', { name: 'Start call', exact: true }).boundingBox();
    await shot(small, 'voice-panel-390x420-light.png');
    expect(panel!.y + panel!.height).toBeLessThanOrEqual(call!.y);
    await small.close();
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 120_000);

test('a model without speech eagerness gives the voice the full width', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-voice-old-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config.replace('gpt-live-1.2', 'gpt-live-1.1'));
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    for (const size of sizes) {
      for (const scheme of ['light', 'dark'] as const) {
        const page = await germanPage(browser, runtime.url, size, scheme);
        await page.getByRole('combobox', { name: 'Voice', exact: true }).waitFor();
        expect(await page.getByRole('combobox', { name: 'Pause before replying' }).count()).toBe(0);
        const field = await page
          .getByRole('combobox', { name: 'Voice', exact: true })
          .boundingBox();
        const model = await page.getByRole('combobox', { name: 'Thinking' }).boundingBox();
        expect(Math.abs(field!.width - model!.width)).toBeLessThan(2);
        await shot(page, `voice-model-1.1-${size.width}x${size.height}-${scheme}.png`);
        await page.close();
      }
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
