import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const narrow = { width: 390, height: 844 };
const wide = { width: 1200, height: 900 };

async function withSettings(
  path: string,
  work: (page: Page, home: string) => Promise<void>,
  viewport = wide,
  setup?: (home: string) => void,
) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-settings-'));
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(home, { force: true, recursive: true }),
  ];
  try {
    setup?.(home);
    const runtime = startTestRuntime(
      { home, cwd: home, port: 0 },
      {
        liveModelGet: () => Promise.reject(new Error('Offline browser fixture')),
        liveSockets: {
          open: () => {
            throw new Error('No calls in settings tests');
          },
        },
      },
    );
    cleanup.unshift(runtime.close);
    const browser = await chromium.launch({ timeout: 5000 });
    cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(5000);
    await page.goto(new URL(path, runtime.url).href);
    await work(page, home);
  } finally {
    for (const close of cleanup) await close();
  }
}

test('choose a documented language, save a custom tag, and restore the default', async () => {
  await withSettings(
    '/settings/voice',
    async (page) => {
      const language = page.getByRole('combobox', { name: 'Language', exact: true });
      await language.click();
      await page.getByRole('option', { name: 'German', exact: true }).click();
      await page.waitForSelector('[aria-label="Language"][data-value="tag:de"]:enabled');
      await language.click();
      await page.getByRole('option', { name: 'Custom language' }).click();
      await page.getByRole('textbox', { name: 'Language tag' }).fill('de-AT');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.waitForSelector('[aria-label="Language"][data-value="custom"]:enabled');
      await page.reload();
      const tag = page.getByRole('textbox', { name: 'Language tag' });
      await tag.waitFor();
      expect(await tag.inputValue()).toBe('de-AT');
      await language.click();
      await page.getByRole('option', { name: 'Use inherited language' }).click();
      await page.waitForSelector('[aria-label="Language"][data-value="default"]:enabled');
      expect(await tag.count()).toBe(0);
    },
    narrow,
    (home) => {
      writeFileSync(
        join(home, 'config.toml'),
        'config_version=1\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\n',
      );
    },
  );
}, 15000);

test('Personalization reloads a higher priority rule and shows why the old file was skipped', async () => {
  await withSettings(
    '/settings/personalization',
    async (page, home) => {
      await page.getByText(/\/CLAUDE\.md$/).waitFor();
      const rule = join(home, 'AGENTS.md');
      writeFileSync(rule, 'Fixture rule content');
      expect(await page.getByText(/\/AGENTS\.md$/).count()).toBe(0);
      await page.getByRole('button', { name: 'Reload rules' }).press('Enter');
      await page.getByText('Rules reloaded', { exact: true }).waitFor();
      expect(await page.getByText(/\/AGENTS\.md$/).count()).toBe(1);
      expect(await page.getByText(/\/CLAUDE\.md$/).count()).toBe(1);
      expect(await page.getByText('Skipped because the selected file takes priority').count()).toBe(
        1,
      );
      expect(await page.getByText('Loaded', { exact: true }).count()).toBe(1);
      expect(await page.getByText('Fixture rule content', { exact: true }).count()).toBe(0);
      expect(readFileSync(rule, 'utf8')).toBe('Fixture rule content');
      expect(
        await page
          .locator('main')
          .filter({ hasText: 'Rule and skill files' })
          .getByRole('textbox')
          .count(),
      ).toBe(0);
    },
    narrow,
    (home) => writeFileSync(join(home, 'CLAUDE.md'), 'Original fixture rule'),
  );
});

test('Back to app leaves Settings after opening a direct Models link', async () => {
  await withSettings(
    '/settings/models',
    async (page) => {
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('link', { name: 'Models', exact: true }).click();
      await page.setViewportSize(wide);
      await page.getByRole('button', { name: 'Back to app' }).click();
      await page.waitForURL((url) => url.pathname === '/', { timeout: 1500 });
    },
    narrow,
  );
});

test('the default Models view keeps its controls when resizing the Settings landing page', async () => {
  await withSettings('/settings', async (page) => {
    await page.getByText('Setting sources', { exact: true }).click();
    await page.setViewportSize(narrow);
    await page.getByRole('button', { name: 'Back', exact: true }).waitFor();
    await page.getByText('Setting sources', { exact: true }).waitFor({ state: 'hidden' });
    await page.setViewportSize(wide);
    await page.getByText('Setting sources', { exact: true }).waitFor();
    expect(
      await page.locator('details[open] > summary', { hasText: 'Setting sources' }).count(),
    ).toBe(1);
    expect(new URL(page.url()).pathname).toBe('/settings');
  });
});

test('resizing keeps focus on visible settings and moves it when navigation disappears', async () => {
  await withSettings('/settings/models', async (page) => {
    const provider = page.getByRole('combobox', { name: 'Voice provider' });
    await provider.focus();
    await page.setViewportSize(narrow);
    const back = page.getByRole('button', { name: 'Back', exact: true });
    await back.waitFor();
    expect(await provider.evaluate((node) => node === document.activeElement)).toBe(true);
    await back.focus();
    await page.setViewportSize(wide);
    await page.waitForFunction(() => document.activeElement?.textContent === 'Models', undefined, {
      timeout: 1500,
    });
  });
});
