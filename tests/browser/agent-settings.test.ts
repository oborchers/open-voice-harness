import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import lists from '../fixtures/acp-model-options.json';

async function withAgent(
  viewport: { width: number; height: number },
  work: (page: Page, saved: () => string) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-agents-'));
  const peer = [resolve('tests/fixtures/acp-model-peer.mjs'), join(home, 'agent.log'), 'pi'];
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="none"
[profile]
secret_store="file"
[profile.agents.pi]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([...peer, '', 'pi-acp'])}
`,
  );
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
    await page.goto(new URL('/settings/agents', runtime.url).href);
    await work(page, () => readFileSync(join(home, 'state/preferences/agent-models.toml'), 'utf8'));
  } finally {
    for (const close of cleanup) await close();
  }
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`choose a model and thinking level for one agent at ${viewport.width} pixels`, async () => {
    await withAgent(viewport, async (page, saved) => {
      const row = page.getByRole('button', { name: /^Pi / });
      await row.click();
      const model = page.locator('button[aria-labelledby$="-value"]');
      await page.waitForSelector('button[aria-labelledby$="-value"]:not([aria-busy])');
      await model.click();
      const search = page.getByRole('combobox', { name: 'Search models' });
      await search.fill('gpt-6.2 sol');
      const first = lists.pi.models.find(({ name }) => name.endsWith('GPT-6.2 Sol'))!;
      await page.getByRole('option', { name: first.name, exact: true }).click();
      await page.waitForSelector(`button[data-value="${first.value}"]:enabled:not([aria-busy])`);
      const thinking = page.getByRole('combobox', { name: 'Thinking' });
      await thinking.click();
      await page.getByRole('option', { name: 'High', exact: true }).click();
      await page.waitForSelector('[aria-label="Thinking"][data-value="high"]:enabled');
      expect(saved()).toContain(first.value);
      expect(saved()).toContain('high');
      expect(await page.getByText('never asks for permission').count()).toBe(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.reload();
      await row.click();
      await page.waitForSelector(`button[data-value="${first.value}"]`);
      expect(await model.textContent()).toContain('GPT-6.2 Sol');
      await page.getByRole('button', { name: 'All agents' }).click();
      expect(await row.textContent()).toContain('GPT-6.2 Sol · High');
    });
  }, 30000);
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`set and remove the key of one agent at ${viewport.width} pixels`, async () => {
    await withAgent(viewport, async (page) => {
      await page.getByRole('button', { name: /^Pi / }).click();
      const section = page.getByRole('region', { name: 'Key', exact: true });
      await section.getByText('Not set').waitFor();
      const remove = section.getByRole('button', { name: 'Remove key OPENROUTER_API_KEY' });
      expect(await remove.isDisabled()).toBe(true);
      expect(await section.getByText('A sign-in stored in the agent wins').count()).toBe(1);

      await section.getByRole('button', { name: 'Set key OPENROUTER_API_KEY' }).click();
      const input = section.getByLabel('New key for OPENROUTER_API_KEY');
      await input.fill('synthetic-browser-key');
      await section.getByRole('button', { name: 'Save key' }).click();
      await section.getByText('OPENROUTER_API_KEY saved.').waitFor();
      await section.getByText('Set', { exact: true }).waitFor();
      expect(await input.count()).toBe(0);
      await page.reload();
      await page.getByRole('button', { name: /^Pi / }).click();
      await section.getByText('Set', { exact: true }).waitFor();
      expect(await page.content()).not.toContain('synthetic-browser-key');
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);

      await remove.click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Remove key' }).click();
      await section.getByText('Not set').waitFor();

      // A refused save says so and keeps the field for another try.
      await page.route('**/settings/secrets', (route) =>
        route.request().method() === 'POST' ? route.fulfill({ status: 500 }) : route.continue(),
      );
      await section.getByRole('button', { name: 'Set key OPENROUTER_API_KEY' }).click();
      await input.fill('synthetic-browser-key');
      await section.getByRole('button', { name: 'Save key' }).click();
      await section.getByRole('alert').waitFor();
      expect(await input.count()).toBe(1);
    });
  }, 30000);
}
