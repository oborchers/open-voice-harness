import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { taskText } from '@ovh/core';
import type { ConversationSelection } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="none"
[profile.live]
adapter="fake"
[profile.summary]
enabled = false
`,
  );
  // Nothing is installed here, which a running session does not need.
  const runtime = startTestRuntime({ home, cwd: home, port: 0 }, { hasProgram: () => false });
  const response = await fetch(new URL('v1/conversations', runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  });
  const { conversation } = (await response.json()) as ConversationSelection;
  return { runtime, path: `c/${conversation.id}` };
}

const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
])
  for (const colorScheme of ['light', 'dark'] as const)
    test(`set up a running session and see its waiting task at ${viewport.width}, ${colorScheme}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-browser-session-'));
      const { runtime, path } = await fixture(home);
      const browser = await chromium.launch({ timeout: 5000 });
      try {
        const page = await browser.newPage({ viewport, colorScheme, reducedMotion: 'reduce' });
        page.setDefaultTimeout(5000);
        const shot = async (name: string) => {
          expect(await overflows(page)).toBe(false);
          if (!screenshots) return;
          mkdirSync(screenshots, { recursive: true });
          await page.screenshot({
            path: join(screenshots, `${name}-${viewport.width}-${colorScheme}.png`),
          });
        };
        const agents = new URL('settings/agents', runtime.url).href;
        const open = () => page.getByRole('button', { name: /^Running session / }).click();

        await page.goto(agents);
        await shot('agents-before');
        await page.getByRole('button', { name: 'Add agent Running session' }).click();
        await open();
        await page.getByText('one only at its next input').waitFor();
        await shot('session-page');
        await page.getByRole('button', { name: 'Create token' }).click();
        await page.getByRole('heading', { name: 'New bearer token' }).waitFor();
        await page.getByText('claude plugin install ovh@open-voice-harness').waitFor();
        await page.locator('pre', { hasText: '/ovh-sessions:ovh-take' }).waitFor();
        await shot('session-steps');
        await page.getByRole('button', { name: 'Close token details' }).click();
        await page.getByText('connects with the token “desk”').waitFor();

        const work = taskText('Check whether the build is green');
        const { taskId } = runtime.agents.submit('desk', work, 'build');
        await page.goto(new URL(path, runtime.url).href);
        if (viewport.width < 800) await page.getByRole('button', { name: /^More/ }).click();
        await page
          .getByRole(viewport.width < 800 ? 'menuitem' : 'button', { name: /^Tasks/ })
          .click();
        const tasks = page.getByRole('complementary', { name: 'Tasks' });
        await tasks.getByText('Waits for your session').waitFor();
        await tasks.getByText(/^Since /).waitFor();
        await shot('task-waits');

        await page.goto(agents);
        await open();
        await page.locator('summary', { hasText: 'Advanced' }).click();
        const remove = page.getByRole('button', { name: 'Remove agent Running session' });
        await page.getByText('You can’t remove this yet').waitFor();
        expect(await remove.getAttribute('aria-disabled')).toBe('true');
        await page.getByText('You can’t remove this yet').scrollIntoViewIfNeeded();
        await shot('remove-blocked');

        // The page stays open while the task ends.
        await runtime.agents.cancel(taskId);
        await page
          .getByText('You can’t remove this yet')
          .waitFor({ state: 'detached', timeout: 8000 });
        await remove.click();
        await page.getByText('Not added. Add it under Advanced.').waitFor();
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 30000);
