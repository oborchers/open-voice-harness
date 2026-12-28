import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { chromium, webkit } from './engines';
import { conversationId } from '@ovh/core';
import type { ExternalAgentResult } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';
import { waitAgentTask } from '../integration/agent-wait';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Agent question fixture"
[profile.live]
adapter = "fake"
[profile.summary]
enabled = false
[profile.agent_jobs]
agents = ["worker"]
require_idle_voice = false
[profile.agents.worker]
backend = "acp"
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([resolve('tests/fixtures/acp-form-peer.mjs'), join(home, 'received.json')])}
`,
  );
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const token = createToken({ home, cwd: home }, 'planner', true);
  const response = await fetch(new URL('v1/agents/submit', runtime.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ agent: 'worker', prompt: 'Set up the project', idempotency_key: 'one' }),
  });
  expect(response.status).toBe(200);
  const { taskId } = (await response.json()) as ExternalAgentResult;
  const path = `c/${conversationId(runtime.messages.ports.sessionId)}`;
  return { runtime, taskId, path };
}

for (const [name, engine] of [
  ['chromium', chromium],
  ['webkit', webkit],
] as const)
  for (const scheme of ['light', 'dark'] as const)
    test(`a question with a selection is answered on a phone in ${name}, ${scheme}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-agent-question-'));
      const { runtime, taskId, path } = await fixture(home);
      const browser = await engine.launch();
      const shot = async (page: Page, view: string) => {
        const wide = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        expect(wide).toBe(false);
        if (!screenshots) return;
        mkdirSync(screenshots, { recursive: true });
        await page.screenshot({ path: join(screenshots, `${view}-${name}-${scheme}.png`) });
      };
      try {
        const page = await browser.newPage({
          viewport: { width: 390, height: 844 },
          colorScheme: scheme,
          reducedMotion: 'reduce',
          hasTouch: true,
        });
        page.setDefaultTimeout(7500);
        await page.goto(new URL(path, runtime.url).href);
        await page.getByRole('button', { name: /^More/ }).tap();
        await page.getByRole('menuitem', { name: /tasks/i }).tap();
        const tasks = page.getByRole('complementary', { name: 'Tasks' });
        const send = tasks.getByRole('button', { name: 'Send answer' });
        await send.waitFor();
        expect(await send.isDisabled()).toBe(true);
        await shot(page, 'question');

        await tasks.getByRole('radio', { name: /^Postgres/ }).tap();
        await tasks.getByRole('checkbox', { name: /^Lint/ }).tap();
        await tasks.getByRole('checkbox', { name: /^Unit tests/ }).tap();
        await tasks.getByRole('textbox', { name: /add to your selection/ }).fill('Docs too');
        await send.scrollIntoViewIfNeeded();
        await shot(page, 'picked');
        await send.tap();

        await waitAgentTask(runtime.store, taskId, 'completed');
        expect(JSON.parse(readFileSync(join(home, 'received.json'), 'utf8'))).toEqual({
          action: 'accept',
          content: {
            question_0: 'Postgres',
            question_1: ['Lint', 'Unit tests'],
            question_1_custom: 'Docs too',
          },
        });
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 30_000);
