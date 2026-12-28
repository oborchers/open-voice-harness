import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeAgent } from '@ovh/agents';
import type { ModelTurn } from '@ovh/core/contracts';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';

const start = 'Start the research.';
const cancel = 'Cancel the research.';
const reply = 'The task still runs until you confirm the cancellation.';

/** A text model that starts one task, then prepares its cancellation and answers in text. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-browser-cancel-'));
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
conversation_titles = false
[profile.agents.worker]
backend = "scripted"
`,
  );
  const cancelled: string[] = [];
  let task = '';
  const call = (name: string, input: Record<string, string>) => ({
    text: '',
    toolCalls: [{ id: name, name, input }],
    finish: 'tools' as const,
  });
  const turn = (input: ModelTurn) => {
    const words = String(input.task);
    if (input.exchanges.length) {
      task ||= String(input.exchanges[0]!.results[0]!.text).match(/task_[0-9A-Z]+/)![0];
      return {
        text: words === cancel ? reply : 'Started.',
        toolCalls: [],
        finish: 'stop' as const,
      };
    }
    if (words === start)
      return call('agent_submit', {
        agent: 'worker',
        prompt: 'Research the topic',
        idempotency_key: 'research',
      });
    return call('agent_cancel', { task_id: task });
  };
  const runtime = startTestRuntime(
    { cwd: root, home, port: 0 },
    {
      textModel: { turn: (input) => Promise.resolve(turn(input)) },
      agents: {
        backends: new Map([
          [
            'scripted',
            ({ id }) => {
              const backend = new FakeAgent(id);
              const stop = backend.cancel.bind(backend);
              backend.cancel = (taskId) => {
                cancelled.push(taskId);
                return stop(taskId);
              };
              return { connect: () => Promise.resolve(), backend };
            },
          ],
        ]),
      },
    },
  );
  return {
    runtime,
    cancelled,
    task: () => task,
    close() {
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

async function type(page: Page, text: string, answer: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('log').getByText(answer, { exact: true }).waitFor();
}

for (const [device, viewport] of [
  ['a phone', { width: 375, height: 667 }],
  ['a desktop', { width: 1100, height: 800 }],
] as const) {
  test(`a typed cancellation is confirmed by a button that ${device} shows`, async () => {
    const browser = await chromium.launch();
    const f = fixture();
    try {
      const page = await browser.newPage({ viewport, hasTouch: viewport.width < 500 });
      page.setDefaultTimeout(5000);
      await page.goto(f.runtime.url);
      await type(page, start, 'Started.');
      await type(page, cancel, reply);
      expect(f.cancelled).toEqual([]);
      const waiting = page.getByRole('button', { name: 'Waiting for approval' });
      // In view without any scrolling by the reader, right where the answer names it.
      await page.waitForFunction(
        (button) => {
          const { top, bottom, height } = button.getBoundingClientRect();
          return height > 0 && top >= 0 && bottom <= window.innerHeight;
        },
        await waiting.elementHandle(),
      );
      await waiting.click();
      const confirm = page.getByRole('button', { name: 'Yes, cancel this task' });
      await confirm.waitFor();
      await confirm.click();
      await confirm.waitFor({ state: 'detached' });
      expect(f.cancelled).toEqual([f.task()]);
    } finally {
      await browser.close();
      f.close();
    }
  }, 30_000);
}
