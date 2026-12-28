import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserType, Page } from 'playwright';
import { chromium, webkit } from './engines';
import geminiModelList from '../fixtures/gemini-model-list.json';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const providers = {
  'gpt-live': { name: 'OpenAI GPT-Live', key: 'OpenAI API key', variable: 'OPENAI_API_KEY' },
  'gemini-live': { name: 'Google Gemini Live', key: 'Gemini API key', variable: 'GEMINI_API_KEY' },
} as const;
type Provider = keyof typeof providers;

function environment(present: string) {
  return {
    get: (name: string) => Promise.resolve(name === present ? 'synthetic-first-key' : undefined),
    set: () => Promise.resolve(),
  };
}

async function capture(page: Page, name: string) {
  if (!screenshots) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: join(screenshots, `${name}-${colorScheme}.png`) });
  }
}

async function switchProvider(page: Page, first: Provider, next: Provider, shot: string) {
  const { name, key, variable } = providers[next];
  const provider = page.getByRole('combobox', { name: 'Voice provider' });
  const missing = page.getByText(
    `${name} is not available yet: Save the missing ${key} under API keys at the server’s local address, or set ${variable} on the server and restart.`,
    { exact: true },
  );
  await missing.waitFor();
  await provider.click();
  const unavailable = page.getByRole('option', { name: `${name} (unavailable)`, exact: true });
  expect(await unavailable.getAttribute('aria-disabled')).toBe('true');
  await page.keyboard.press('Escape');
  await missing.scrollIntoViewIfNeeded();
  await capture(page, `${shot}-without-key`);

  await page.getByRole('link', { name: 'Manage voice provider API keys' }).click();
  const source = page.getByRole('region', { name: `Key source ${variable}` });
  await source.getByRole('button', { name: 'Save a key on this server' }).click();
  await source.getByLabel(`New key for ${name}, Voice`).fill('synthetic-second-key');
  await source.getByRole('button', { name: 'Save key' }).click();
  await page.getByText('Key saved.', { exact: true }).waitFor();

  await page.goBack();
  await provider.click();
  await page.getByRole('option', { name, exact: true }).click();
  await provider.filter({ hasText: name }).waitFor();
  await page.reload();
  await provider.filter({ hasText: name }).waitFor();
  expect(await missing.count()).toBe(0);
  expect(await page.getByText(providers[first].name + ' is not available yet').count()).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await capture(page, `${shot}-switched`);
}

async function check(engine: BrowserType, first: Provider, next: Provider) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-provider-'));
  const home = join(root, 'ovh');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1\n[profile.live]\nadapter="${first}"\n`,
  );
  const runtime = startTestRuntime(
    { home, cwd: home, port: 0 },
    {
      liveModelGet: (url) =>
        Promise.resolve(
          new URL(url).hostname === 'api.openai.com'
            ? { data: [{ id: 'gpt-live-1.2' }, { id: 'gpt-6-luna' }] }
            : geminiModelList,
        ),
      secrets: { registry: new Map([['env', environment(providers[first].variable)]]) },
    },
  );
  const browser = await engine.launch({ timeout: 10_000 });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(5000);
    await page.goto(new URL('/settings/models', runtime.url).href);
    await switchProvider(page, first, next, `${engine.name()}-to-${next}`);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(root, { force: true, recursive: true });
  }
}

for (const engine of [chromium, webkit])
  for (const [first, next] of [
    ['gemini-live', 'gpt-live'],
    ['gpt-live', 'gemini-live'],
  ] as const)
    test(
      `a phone switches from ${first} to ${next} without a profile edit in ${engine.name()}`,
      () => check(engine, first, next),
      30_000,
    );
