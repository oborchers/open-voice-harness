import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const narrow = { width: 390, height: 844 };
const wide = { width: 1200, height: 900 };

async function withSettings(path: string, work: (page: Page) => Promise<void>, viewport = wide) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-settings-'));
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(home, { force: true, recursive: true }),
  ];
  try {
    const runtime = startTestRuntime({ home, cwd: home, port: 0 });
    cleanup.unshift(runtime.close);
    const browser = await chromium.launch({ timeout: 5000 });
    cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(5000);
    await page.goto(new URL(path, runtime.url).href);
    await work(page);
  } finally {
    for (const close of cleanup) await close();
  }
}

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
