import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { ConversationSelection, SessionId, TranscriptToolEvent } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { device: 'phone', width: 390, height: 844, scheme: 'light' },
  { device: 'phone', width: 390, height: 844, scheme: 'dark' },
  { device: 'desktop', width: 1440, height: 900, scheme: 'light' },
  { device: 'desktop', width: 1440, height: 900, scheme: 'dark' },
] as const;
const summary = 'Lists every box with its room. Use it when something is packed for a move.';

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Skill row fixture"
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
  let calls = 0;
  const call = (
    tool: string,
    input: object,
    state: TranscriptToolEvent['state'],
    skill?: TranscriptToolEvent['skill'],
  ) => {
    const callId = parseId('call', `call_${String(++calls).padStart(26, '0')}`);
    const event = { tool, callId, source: 'Runtime', ...(skill ? { skill } : {}) };
    const said = { role: 'agent', origin: 'agent', hearing: 'received', text: '' } as const;
    runtime.store.transcript(session, {
      ...said,
      toolEvent: { ...event, kind: 'tool_call', state: 'running', detail: JSON.stringify(input) },
    });
    runtime.store.transcript(session, {
      ...said,
      toolEvent: { ...event, kind: 'tool_result', state },
    });
  };
  runtime.store.transcript(session, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    text: 'Help me pack for the move.',
  });
  call('skills_list', { offset: 0 }, 'completed');
  call('glob', { pattern: '*.md' }, 'completed');
  call('skill_load', { name: 'packing-list' }, 'completed', { name: 'packing-list', summary });
  call('read', { path: 'skills/van-booking/SKILL.md' }, 'completed', {
    name: 'van-booking',
    summary: 'Books a van for a given day.',
  });
  call('skill_load', { name: 'floor-plan' }, 'failed');
  call('glob', { pattern: 'boxes/*' }, 'completed');
  call('grep', { pattern: 'kitchen' }, 'completed');
  return runtime;
}

test.each(layouts)(
  'a loaded skill has its own row on a ${device} in ${scheme} colours',
  async (layout) => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-skill-row-'));
    const runtime = await fixture(home);
    const browser = await chromium.launch();
    try {
      const mobile = layout.device === 'phone';
      const page = await browser.newPage({
        viewport: { width: layout.width, height: layout.height },
        colorScheme: layout.scheme,
        isMobile: mobile,
        hasTouch: mobile,
      });
      page.setDefaultTimeout(7500);
      await page.goto(runtime.url);
      if (mobile)
        await page.getByRole('button', { name: 'Show conversations', exact: true }).click();
      await page.getByRole('button', { name: 'Help me pack for the move.', exact: true }).click();
      const log = page.getByRole('log');
      const loaded = log.getByText('Loaded skill packing-list', { exact: true });
      await loaded.waitFor();
      await log.getByText('Loaded skill van-booking', { exact: true }).waitFor();
      await log.getByText('Couldn’t load skill floor-plan', { exact: true }).waitFor();
      expect(await log.locator('[data-tool-group]').count()).toBe(2);
      expect(await log.locator('[data-tool-group] details').filter({ hasText: 'skill' }).count())
        // The list of skills is an ordinary call and stays in its group.
        .toBe(1);
      const short = log.getByText(summary, { exact: true });
      expect(await short.isVisible()).toBe(false);
      if (mobile) await loaded.tap();
      else await loaded.click();
      await short.waitFor();
      const row = log.locator('details').filter({ has: page.getByText(summary) });
      const bounds = (await row.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(layout.width);
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `skill-row-${layout.device}-${layout.scheme}.png`),
        });
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
  30_000,
);
