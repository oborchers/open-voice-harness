import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page } from 'playwright';
import { chromium, webkit } from './engines';
import { conversationId } from '@ovh/core';
import type { ExternalAgentResult } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { textPdf } from '../fixtures/documents';
import { startTestRuntime } from '../fixtures/runtime';
import { waitAgentTask } from '../integration/agent-wait';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const topic = 'Kitchen renovation';
/** As long as a topic may be, without a place to break. */
const long = 'Renovation'.repeat(8);

async function fixture(home: string) {
  const document = join(home, 'plan.pdf');
  writeFileSync(document, textPdf('The grey floor tiles are ordered.'));
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Work topic fixture"
[profile.live]
adapter = "fake"
[profile.summary]
enabled = false
[profile.approvals]
mode = "auto"
[profile.agent_jobs]
agents = ["worker"]
require_idle_voice = false
[profile.agents.worker]
backend = "acp"
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([resolve('tests/fixtures/acp-topic-peer.mjs'), document])}
`,
  );
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const token = createToken({ home, cwd: home }, 'planner', true);
  const post = async <T>(path: string, body: object) => {
    const response = await fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  };
  const submit = (prompt: string, subject: object) =>
    post<ExternalAgentResult>('v1/agents/submit', {
      agent: 'worker',
      prompt,
      idempotency_key: prompt,
      ...subject,
    });
  const conversation = conversationId(runtime.messages.ports.sessionId);
  const text = (title: string, subject: object) =>
    post('v1/artifacts', { conversation_id: conversation, title, text: 'Grey tiles.', ...subject });
  const done = await submit('Order the floor tiles', { topic });
  await waitAgentTask(runtime.store, done.taskId, 'completed');
  await text('Tile order', { topic });
  await text('Paint list', { topic: long });
  await text('Shopping list', {});
  // It never answers, so the Tasks area holds a running task beside the finished one.
  await submit(`wait ${join(home, 'never')}`, { topic });
  return { runtime, path: `c/${conversation}` };
}

const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

async function area(page: Page, name: RegExp) {
  await page.getByRole('button', { name: /^More/ }).tap();
  await page.getByRole('menuitem', { name }).tap();
}

for (const [name, engine] of [
  ['chromium', chromium],
  ['webkit', webkit],
] as const)
  for (const scheme of ['light', 'dark'] as const)
    test(`topic of tasks, results, texts and files on a phone in ${name}, ${scheme}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-work-topic-'));
      const { runtime, path } = await fixture(home);
      const browser = await engine.launch();
      const shot = async (page: Page, view: string) => {
        expect(await overflows(page)).toBe(false);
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

        // The first text of another sender lies over the history.
        const shown = page.getByRole('region', { name: 'Tile order' });
        await shown.locator('[data-topic]').getByText(topic).waitFor();
        await shot(page, 'text');
        await shown.getByRole('button', { name: 'Close text' }).tap();

        const card = page.getByRole('button', { name: /Paint list/ });
        await card.locator('[data-topic]').getByText(long).waitFor();
        const plain = page.getByRole('button', { name: /Shopping list/ });
        expect(await plain.locator('[data-topic]').count()).toBe(0);
        await page.locator('[data-topic]').getByText(topic).first().waitFor();
        await shot(page, 'conversation');

        // The file that the task returned has none of its own and shows the one of the task.
        await area(page, /^Texts and files/);
        await page.getByRole('button', { name: /^plan\.pdf From/ }).tap();
        const file = page.getByRole('region', { name: 'plan.pdf' });
        await file.locator('[data-topic]').getByText(topic).waitFor();
        await shot(page, 'file');
        await file.getByRole('button', { name: 'Close file' }).tap();

        await area(page, /tasks/i);
        const tasks = page.getByRole('complementary', { name: 'Tasks' });
        // The running task is a card, the finished one a row of the transcript.
        await tasks.locator('[data-topic]').nth(1).waitFor();
        expect(await tasks.locator('[data-topic]').allTextContents()).toEqual([topic, topic]);
        await shot(page, 'tasks');
        await page.goBack();

        await area(page, /^Inbox/);
        await page.getByRole('tab', { name: /^Results/ }).tap();
        const list = page.getByRole('list', { name: 'Inbox items' });
        await list.locator('[data-topic]').getByText(topic).waitFor();
        await shot(page, 'inbox-results');
        await page.getByRole('tab', { name: /^Texts/ }).tap();
        await list.locator('[data-topic]').getByText(long).waitFor();
        await shot(page, 'inbox-texts');
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 30_000);
