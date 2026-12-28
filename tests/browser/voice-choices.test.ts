import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.2"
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

/** The page shows the end at once, the server a moment later. Only then may the page close. */
async function ended(page: Page) {
  await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
  await page.waitForFunction(async () => {
    const status = (await (await fetch('/v1/call')).json()) as { call?: unknown };
    return !status.call;
  });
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
  await page.getByRole('button', { name: 'Voice', exact: true }).waitFor();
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
        const field = page.getByRole('button', voice);
        const option = (name: string) => page.getByRole('option', { name: new RegExp(`^${name}`) });
        await field.click();
        await option('Juni').waitFor();
        await page.getByText('Recommended for German', { exact: true }).waitFor();
        await shot(page, `voice-list-${tag}.png`);
        const options = await page.getByRole('option').allTextContents();
        const at = (name: string) => options.findIndex((text) => text.startsWith(name));
        expect(at('Juni')).toBeLessThan(at('Halo'));
        await option('Nuri').click();
        await page.getByRole('combobox', pause).click();
        await page.getByRole('option', { name: 'Longer pause' }).click();
        await page.getByRole('combobox', pause).filter({ hasText: 'Longer pause' }).waitFor();
        await shot(page, `voice-nuri-longer-${tag}.png`);
        await field.click();
        await option('Juni').click();
        await page.getByRole('combobox', pause).click();
        await page.getByRole('option', { name: 'Shorter pause' }).click();
        await field.filter({ hasText: 'Juni · German' }).waitFor();
        await page.keyboard.press('Escape');
        await page.reload();
        await page.getByRole('button', choice).click();
        await field.filter({ hasText: 'Juni · German' }).waitFor();
        await page.getByRole('combobox', pause).filter({ hasText: 'Shorter pause' }).waitFor();
        await page.keyboard.press('Escape');
        frames.length = 0;
        await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
        await page.getByText('Listening', { exact: true }).waitFor();
        const start = frames.join('\n');
        expect(start).toContain('"voice":"juni"');
        expect(start).toContain('"speech_eagerness":"high"');
        await page.getByRole('button', { name: 'End call' }).click();
        await ended(page);
        // Back to the provider defaults so the next run starts clean.
        await page.getByRole('button', choice).click();
        await page.getByRole('button', { name: 'Show call settings' }).click();
        await page.getByRole('button', voice).click();
        await page.getByRole('option', { name: /^Default/ }).click();
        await page.getByRole('button', voice).filter({ hasText: 'Default (Juni)' }).waitFor();
        await page.getByRole('combobox', pause).click();
        await page.getByRole('option', { name: 'Default (medium)' }).click();
        await page.getByRole('combobox', pause).filter({ hasText: 'Default' }).waitFor();
        await page.close();
      }
    }
    const unchosen = await germanPage(browser, runtime.url, sizes[1]!, 'light');
    await unchosen.keyboard.press('Escape');
    frames.length = 0;
    await unchosen.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await unchosen.getByText('Listening', { exact: true }).waitFor();
    expect(frames.join('\n')).toContain('"voice":"juni"');
    await unchosen.getByRole('button', { name: 'End call' }).click();
    await ended(unchosen);
    await unchosen.close();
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
        await page.getByRole('button', { name: 'Voice', exact: true }).waitFor();
        expect(await page.getByRole('combobox', { name: 'Pause before replying' }).count()).toBe(0);
        const field = await page.getByRole('button', { name: 'Voice', exact: true }).boundingBox();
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

const geminiConfig = `config_version=1
[profile]
language = "de-DE"
[profile.live]
adapter = "gemini-live"
[profile.live.adapters.gemini-live]
model = "gemini-live-1"
`;

const library = (language: string, rows: [string, string, string, string][]) =>
  rows.map(([id, name, accent, description]) => ({
    id,
    display_name: name,
    language_code: language,
    accent,
    description,
    context: 'Conversational / Edu',
  }));

/** Stands for Google's model and voice lists. */
function google(url: string): Promise<unknown> {
  const query = new URL(url).searchParams;
  if (!url.includes('/voices')) return Promise.resolve({ models: [] });
  if (query.get('language_code') === 'en-US')
    return Promise.resolve({
      voices: library('en-US', [['Kore', 'Kore', 'General American', 'Firm and direct']]),
    });
  return Promise.resolve({
    voices: library('de-DE', [
      ['de-de-assistant-1', 'Assistant 1', 'Standard German', 'Calm and clear, for long talks'],
      ['de-de-assistant-5', 'Assistant 5', 'Standard German', 'Warm and attentive'],
      ['de-de-techagent-7', 'Tech agent 7', 'Northern German', 'Precise and brisk'],
    ]),
  });
}

/** Saves the call language and opens the page again. */
async function speak(page: Page, language: string | null) {
  const status = await page.evaluate(async (value) => {
    const response = await fetch('/v1/settings/live', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: value }),
    });
    return response.status;
  }, language);
  expect(status).toBe(200);
  await page.reload();
}

test('a German Gemini call lists the library voices and searches them', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-voice-gemini-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), geminiConfig);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: google },
  );
  const browser = await chromium.launch();
  const voice = { name: 'Voice', exact: true } as const;
  try {
    for (const size of sizes) {
      for (const scheme of ['light', 'dark'] as const) {
        const tag = `${size.width}x${size.height}-${scheme}`;
        const page = await browser.newPage({
          baseURL: runtime.url,
          viewport: size,
          colorScheme: scheme,
          reducedMotion: 'reduce',
        });
        page.setDefaultTimeout(7500);
        await page.goto('/settings/voice');
        const field = page.getByRole('button', voice);
        await field.filter({ hasText: 'Default (Assistant 5)' }).waitFor();
        await field.click();
        await page.getByRole('option', { name: /^Assistant 5/ }).waitFor();
        await page.getByText('Recommended for German (Germany)', { exact: true }).waitFor();
        await shot(page, `gemini-settings-list-${tag}.png`);
        await page.getByRole('combobox', { name: 'Search voices' }).fill('northern');
        expect(await page.getByRole('option').allTextContents()).toHaveLength(2);
        await page.keyboard.press('Enter');
        await field.filter({ hasText: 'Tech agent 7 · Northern German · German' }).waitFor();
        await shot(page, `gemini-settings-chosen-${tag}.png`);
        // An English call still names the chosen German voice.
        await speak(page, 'en-US');
        await field.filter({ hasText: 'Tech agent 7 · Northern German · German' }).waitFor();
        await speak(page, null);
        await field.click();
        await page.getByRole('option', { name: /^Profile default|^Default/ }).click();
        await field.filter({ hasText: 'Default (Assistant 5)' }).waitFor();
        await page.goto('/');
        await page.getByRole('button', choice).click();
        await page.getByRole('button', voice).click();
        await page.getByRole('option', { name: /^Assistant 5/ }).waitFor();
        await shot(page, `gemini-panel-list-${tag}.png`);
        await page.close();
      }
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 120_000);
