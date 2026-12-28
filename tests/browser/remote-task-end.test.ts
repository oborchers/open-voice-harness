import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium, webkit } from './engines';
import type { ConversationSelection, SessionId } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const hour = 60 * 60 * 1000;

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Remote task fixture"
[profile.live]
adapter = "fake"
[profile.summary]
enabled = false
`,
  );
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const response = await fetch(new URL('v1/conversations', runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  });
  const { conversation } = (await response.json()) as ConversationSelection;
  const session = conversation.id.replace(/^conv_/, 'ses_') as SessionId;
  const said = { role: 'agent', origin: 'agent', hearing: 'received', text: '' } as const;
  runtime.store.transcript(session, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    text: 'Ask the planner to measure the rooms and to order the boxes.',
  });
  const open = (index: number, tool: string, age: number) => {
    const callId = parseId('call', `call_${String(index).padStart(26, '0')}`);
    const call = { callId, source: 'relay', tool };
    const at = new Date(Date.now() - age).toISOString();
    for (const event of [
      { kind: 'tool_call', state: 'running', detail: '{}' },
      { kind: 'tool_result', state: 'waiting_reply' },
    ] as const)
      runtime.store.transcript(session, { ...said, toolEvent: { ...call, ...event } });
    runtime.store.putRecord({
      id: callId,
      sessionId: session,
      state: 'succeeded',
      data: {
        scope: 'live:1',
        providerCallId: tool,
        providerGen: 1,
        name: tool,
        input: {},
        remoteTask: {
          server: 'relay',
          endpoint: 'relay',
          account: 'relay',
          tool,
          state: 'working',
          taskId: `task-${index}`,
          createdAt: at,
          changedAt: at,
          ...(age > hour ? { lastAnsweredAt: new Date(Date.now() - 120_000).toISOString() } : {}),
        },
      },
    });
  };
  open(1, 'measure_rooms', 4 * hour);
  open(2, 'order_boxes', 0);
  // Another conversation is selected, so the one on screen gets no events.
  await fetch(new URL('v1/conversations', runtime.url), {
    method: 'POST',
    headers: { 'Idempotency-Key': crypto.randomUUID() },
  });
  return { runtime, session, path: `c/${conversation.id}` };
}

const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

for (const [name, engine] of [
  ['chromium', chromium],
  ['webkit', webkit],
] as const)
  for (const scheme of ['light', 'dark'] as const)
    test(`a person ends a task of another system on a phone in ${name}, ${scheme}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-remote-end-'));
      const { runtime, session, path } = await fixture(home);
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
        await page.getByRole('button', { name: /^More/ }).tap();
        await page.getByRole('menuitem', { name: /tasks/i }).tap();

        const tasks = page.getByRole('complementary', { name: 'Tasks' });
        const old = tasks.getByRole('listitem').filter({ hasText: /measure/i });
        const fresh = tasks.getByRole('listitem').filter({ hasText: /order/i });
        await old.getByText(/^Running since .+ · last answer /).waitFor();
        await fresh.getByRole('button', { name: 'End task' }).waitFor();
        expect(await fresh.getByText(/Running since/).count()).toBe(0);
        await shot(page, 'list');

        await old.getByRole('button', { name: 'End task' }).tap();
        const question = page.getByRole('alertdialog', { name: 'End task?' });
        await question.waitFor();
        await shot(page, 'confirm');
        await question.getByRole('button', { name: 'End task' }).tap();

        // No server answers here, so nobody can confirm a cancellation.
        await old.getByText('Unknown', { exact: false }).waitFor();
        expect(await old.getByRole('button', { name: 'End task' }).count()).toBe(0);
        await shot(page, 'ended');

        // The outcome stays after a visit to another area.
        await page.goBack();
        await page.getByRole('button', { name: /^More/ }).tap();
        await page.getByRole('menuitem', { name: /^Inbox/ }).tap();
        await page.getByRole('tab', { name: /^Results/ }).waitFor();
        await page.goBack();
        await page.getByRole('button', { name: /^More/ }).tap();
        await page.getByRole('menuitem', { name: /tasks/i }).tap();
        await old.getByText('Unknown', { exact: false }).waitFor();
        const call = parseId('call', 'call_00000000000000000000000001');
        expect(runtime.store.remoteMcp.read(session, call)?.data.remoteTask?.state).toBe('unknown');
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 30_000);
