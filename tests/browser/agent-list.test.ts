import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';

const viewports = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;

/** Set OVH_AGENT_SCREENSHOTS to a folder to keep pictures of every state. */
async function screenshot(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  const output = process.env['OVH_AGENT_SCREENSHOTS'];
  if (output) await page.screenshot({ path: join(output, `${name}.png`), fullPage: true });
}

async function withAgents(
  setup: { programs: string[]; profile?: (home: string) => string },
  view: { width: number; height: number; colorScheme: 'light' | 'dark' },
  work: (page: Page) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-browser-agent-list-'));
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1\n[auth]\nmode="none"\n${setup.profile?.(home) ?? ''}`,
  );
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(home, { force: true, recursive: true }),
  ];
  try {
    const runtime = startTestRuntime(
      { home, cwd: home, port: 0 },
      { hasProgram: (name) => setup.programs.includes(name) },
    );
    cleanup.unshift(runtime.close);
    const browser = await chromium.launch({ timeout: 5000 });
    cleanup.unshift(() => browser.close());
    const { width, height, colorScheme } = view;
    const page = await browser.newPage({ viewport: { width, height }, colorScheme });
    page.setDefaultTimeout(5000);
    await page.goto(new URL('/settings/agents', runtime.url).href);
    await work(page);
  } finally {
    for (const close of cleanup) await close();
  }
}

/** A Goose that knows no provider yet, as a fresh install does. */
function unsetGoose(home: string): string {
  const peer = [resolve('tests/fixtures/acp-model-peer.mjs'), join(home, 'agent.log'), 'goose'];
  return `[profile.agents.goose]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([...peer, 'unset'])}
`;
}

const add = (page: Page, name: string) =>
  page.getByRole('button', { name: `Add agent ${name}`, exact: true });

for (const viewport of viewports)
  for (const colorScheme of ['light', 'dark'] as const) {
    const view = { ...viewport, colorScheme };
    const shot = (page: Page, state: string) =>
      screenshot(page, `${viewport.name}-${colorScheme}-${state}`);

    test(`installed agents are added with one tap, ${viewport.name} ${colorScheme}`, async () => {
      await withAgents({ programs: ['opencode', 'goose'] }, view, async (page) => {
        await add(page, 'OpenCode').waitFor();
        await shot(page, 'installed');
        await add(page, 'OpenCode').click();
        await page.getByRole('button', { name: /^OpenCode / }).waitFor();
        expect(await add(page, 'Goose').count()).toBe(1);
        await shot(page, 'added');
      });
    }, 30000);

    test(`missing agents name their maker, ${viewport.name} ${colorScheme}`, async () => {
      await withAgents({ programs: [] }, view, async (page) => {
        const more = page.getByText('More agents', { exact: true });
        await more.waitFor();
        const link = page.getByRole('link', { name: 'Get OpenCode (opens in a new tab)' });
        expect(await link.isVisible()).toBe(false);
        await shot(page, 'missing-closed');
        await more.click();
        expect(await link.getAttribute('href')).toBe('https://opencode.ai/');
        expect(
          await page.getByRole('link', { name: 'Get Goose (opens in a new tab)' }).isVisible(),
        ).toBe(true);
        // A running session needs no program, so it is the one agent that can be added.
        expect(await page.getByRole('button', { name: /^Add agent/ }).count()).toBe(1);
        expect(await add(page, 'Running session').count()).toBe(1);
        await shot(page, 'missing-open');
        await page
          .getByRole('link', { name: 'Get Goose (opens in a new tab)' })
          .scrollIntoViewIfNeeded();
        await shot(page, 'missing-end');
      });
    }, 30000);

    test(`goose without a provider says what to set, ${viewport.name} ${colorScheme}`, async () => {
      await withAgents({ programs: ['goose'], profile: unsetGoose }, view, async (page) => {
        await page.getByRole('button', { name: /^Goose / }).click();
        await page.getByText('goose configure').waitFor();
        expect(await page.getByText('Couldn’t load the model list').count()).toBe(0);
        await shot(page, 'goose-unset');
      });
    }, 30000);
  }
