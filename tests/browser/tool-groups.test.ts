import { expect, test } from 'bun:test';
import type { SessionId } from '@ovh/core/contracts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { statusArgs } from '../fixtures/tool-args';
import { geminiPeer, provider } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';
import { dataPeer } from './data-peer';

// Gemini runs only declared tools, so its failing calls are declared ones with bad arguments.
const layouts = [
  {
    adapter: 'gpt-live',
    device: 'desktop',
    width: 1440,
    height: 900,
    failing: 'mcp_discover',
    unknown: 'missing_tool',
    summary: 'Searching tools, Listed skills …',
  },
  {
    adapter: 'gemini-live',
    device: 'mobile',
    width: 390,
    height: 844,
    failing: 'read',
    unknown: 'status',
    summary: 'Calling read, Listed skills …',
  },
] as const;
const toolArgs: Record<string, object> = {
  mcp_discover: { query: '' },
  skills_list: { offset: 0 },
  read: { path: 'missing-file.txt' },
  status: statusArgs(`task_${'9'.repeat(26)}`),
};

function fixture(home: string, layout: (typeof layouts)[number]) {
  const gemini = layout.adapter === 'gemini-live';
  const gpt = provider();
  const native = geminiPeer();
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Adjacent tool calls fixture"
[profile.live]
adapter = "${layout.adapter}"
[profile.live.adapters.${layout.adapter}]
model = "${gemini ? 'gemini-live-1' : 'gpt-live-1.1'}"
voice = "${gemini ? 'Kore' : 'nuri'}"
${gemini ? '' : 'responsesModel = "gpt-6-luna"'}
[profile.summary]
enabled = false
`,
  );
  const runtime = startTestRuntime(
    { home, cwd: home, port: 0 },
    { liveSockets: gemini ? native.factory : gpt.factory },
  );
  function round(id: string, names: string[]) {
    const calls = names.map((name, index) => ({
      id: `${id}-${index}`,
      name,
      args: { ...toolArgs[name] },
    }));
    if (gemini) native.call(...calls);
    else {
      for (const call of calls)
        gpt.event({
          type: 'response.output_item.done',
          response_id: id,
          item: {
            type: 'function_call',
            call_id: call.id,
            name: call.name,
            arguments: JSON.stringify(call.args),
          },
        });
      gpt.event({ type: 'response.completed', response: { id } });
    }
  }
  /** Speech between two rounds. Gemini answers a repeated call again only after caller input. */
  function say(sessionId: SessionId, responseId: string, text: string) {
    if (gemini) native.input(text);
    else
      runtime.store.transcript(sessionId, {
        role: 'assistant',
        origin: 'voice',
        hearing: 'played',
        responseId,
        text,
      });
  }
  return { runtime, round, say };
}

async function mockMicrophone(page: Page) {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => {
      const context = new AudioContext();
      return Promise.resolve(context.createMediaStreamDestination().stream);
    };
  });
}

for (const layout of layouts) {
  test(`adjacent tool calls and late replies stay accessible on ${layout.device}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-tool-groups-'));
    const { runtime, round, say } = fixture(home, layout);
    const browser = await chromium.launch();
    try {
      const mobile = layout.device === 'mobile';
      const page = await browser.newPage({
        viewport: { width: layout.width, height: layout.height },
        isMobile: mobile,
        hasTouch: mobile,
      });
      await localMediaPeer(page);
      if (layout.adapter === 'gemini-live') await dataPeer(page);
      page.setDefaultTimeout(7500);
      await mockMicrophone(page);
      await page.goto(runtime.url);
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByText('Listening', { exact: true }).waitFor();
      const store = runtime.store;
      const sessionId = store.events(0)[0]!.sessionId;
      const title = 'Check the tools';
      store.transcript(sessionId, {
        role: 'user',
        origin: 'voice',
        hearing: 'received',
        text: title,
      });
      await page.getByRole('log').getByText(title, { exact: true }).waitFor();
      const { failing, unknown } = layout;
      if (mobile) round('first', [failing, 'skills_list']);
      else {
        round('first-0', [failing]);
        await page.getByText('Searching tools', { exact: true }).waitFor();
        round('first-1', ['skills_list']);
      }
      const groups = page.locator('[data-tool-group]');
      await groups
        .filter({ hasText: '2 tool calls' })
        .getByText('1 failed', { exact: true })
        .waitFor();
      round('first-next', ['agent_list', unknown]);
      const first = groups.filter({ hasText: '4 tool calls' });
      await first.getByText('2 failed', { exact: true }).waitFor();
      say(sessionId, 'speech-1', 'Now check the other tools.');
      round('second', [failing, 'agent_list']);
      await groups.filter({ hasText: '2 tool calls' }).waitFor();
      expect(await groups.count()).toBe(2);

      const summary = first.locator(':scope > summary');
      await summary.getByText(layout.summary, { exact: true }).waitFor();
      say(sessionId, 'speech-2', 'One last check.');
      round('third', ['agent_list']);
      const single = page
        .locator('details:not([data-tool-group] details) > summary')
        .getByText('Listed agents', { exact: true });
      await single.click();
      await page
        .locator('details[open] > summary')
        .getByText('Listed agents', { exact: true })
        .waitFor();
      await single.click();
      expect(await groups.count()).toBe(2);
      const list = first.getByText('Listed skills', { exact: true });
      expect(await list.isVisible()).toBe(false);
      if (mobile) await summary.tap();
      else {
        await summary.focus();
        await page.keyboard.press('Enter');
      }
      await list.waitFor();
      expect(await first.locator(':scope > div > details > summary').count()).toBe(4);
      const bounds = (await first.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(layout.width);
      const output = process.env['OVH_TOOL_GROUP_SCREENSHOTS'];
      if (output) await page.screenshot({ path: join(output, `tools-${layout.device}.png`) });
      if (mobile) await summary.tap();
      else await page.keyboard.press('Space');
      await list.waitFor({ state: 'hidden' });

      const { id: callId } = store.calls(sessionId)[1]!;
      store.transcript(sessionId, {
        role: 'agent',
        origin: 'agent',
        hearing: 'received',
        text: 'A reply arrived after the second round.',
        toolEvent: { kind: 'task_reply', tool: 'skills_list', callId, state: 'completed' },
      });
      // The reply is one folded message, whose text shows as its preview.
      const message = page.locator('[data-session-message]');
      const reply = message.locator(':scope > summary');
      await reply.getByText('A reply arrived after the second round.', { exact: true }).waitFor();
      expect(await reply.count()).toBe(1);
      expect(await groups.count()).toBe(2);
      await first.getByText('2 failed · reply received', { exact: true }).waitFor();
      await reply.click();
      await page.getByRole('link', { name: 'View skills_list call' }).click();
      const call = page.locator(`#tool-${callId}`);
      expect(await call.evaluate((node) => (node as HTMLDetailsElement).open)).toBe(true);
      expect(await call.locator('summary').and(page.locator(':focus')).count()).toBe(1);
      await page.getByRole('button', { name: 'End call', exact: true }).click();
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      await page.reload();
      if (mobile)
        await page.getByRole('button', { name: 'Show conversations', exact: true }).click();
      await page.getByRole('button', { name: title, exact: true }).click();
      await first.getByText('2 failed · reply received', { exact: true }).waitFor();
      await groups.filter({ hasText: '2 tool calls' }).waitFor();
      await single.waitFor();
      expect(await reply.count()).toBe(1);
      expect(await groups.count()).toBe(2);
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
}
