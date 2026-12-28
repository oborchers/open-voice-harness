import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright';
import { chromium } from './engines';
import type { ConversationSelection, JsonValue, SessionId } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { device: 'phone', width: 390, height: 844, scheme: 'light' },
  { device: 'phone', width: 390, height: 844, scheme: 'dark' },
  { device: 'desktop', width: 1440, height: 900, scheme: 'light' },
  { device: 'desktop', width: 1440, height: 900, scheme: 'dark' },
] as const;
const notice = 'The packing list is ready. It names every box, its weight and the room it goes to.';
const answer = 'Yes, everything is ready: the list is printed and the van is booked.';

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Session message fixture"
[profile.live]
adapter = "fake"
[profile.summary]
enabled = false
`,
  );
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const token = createToken({ home, cwd: home }, 'report-agent');
  const post = async (path: string, body?: JsonValue, bearer?: string) => {
    const response = await fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // A question carries its own key, which a header may not contradict.
        ...(bearer ? {} : { 'Idempotency-Key': crypto.randomUUID() }),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as unknown;
  };
  const { conversation } = (await post('v1/conversations')) as ConversationSelection;
  const session = conversation.id.replace(/^conv_/, 'ses_') as SessionId;
  const callId = parseId('call', 'call_00000000000000000000000001');
  const call = { callId, source: 'relay', tool: 'send_to_session' };
  const said = { role: 'agent', origin: 'agent', hearing: 'received' } as const;
  runtime.store.transcript(session, {
    role: 'user',
    origin: 'voice',
    hearing: 'received',
    text: 'Ask the planner whether everything is ready.',
  });
  runtime.store.transcript(session, {
    ...said,
    text: '',
    toolEvent: { ...call, kind: 'tool_call', state: 'running', detail: '{"name":"planner"}' },
  });
  runtime.store.transcript(session, {
    ...said,
    text: '',
    toolEvent: { ...call, kind: 'tool_result', state: 'waiting_reply' },
  });
  runtime.store.transcript(session, {
    ...said,
    text: answer,
    toolEvent: {
      ...call,
      kind: 'task_reply',
      sender: 'planner',
      state: 'completed',
      detail: '{"boxes":12}',
    },
  });
  // The inbox lists a result only for a call whose remote task has ended.
  runtime.store.putRecord({
    id: callId,
    sessionId: session,
    state: 'succeeded',
    data: {
      scope: 'live:1',
      providerCallId: 'ask',
      providerGen: 1,
      name: 'send_to_session',
      input: {},
      remoteTask: {
        server: 'relay',
        endpoint: 'relay',
        account: 'relay',
        tool: 'send_to_session',
        state: 'completed',
        taskId: 'remote-task',
        createdAt: new Date().toISOString(),
      },
    },
  });
  await post(
    'v1/messages/notify',
    { text: notice, priority: 'silent', sender: 'report-agent' },
    token,
  );
  await post(
    'v1/messages/ask',
    { question: 'Should the van come at nine?', sender: 'report-agent', idempotency_key: 'van' },
    token,
  );
  return { runtime, path: `c/${conversation.id}` };
}

/** WCAG contrast of a line of the folded card against what is painted behind it. */
function contrast(line: Locator): Promise<number> {
  return line.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d')!;
    const paint = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
    };
    const luminance = () => {
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    paint(getComputedStyle(document.body).backgroundColor);
    paint(getComputedStyle(element.closest('[data-session-message]')!).backgroundColor);
    const behind = luminance();
    paint(getComputedStyle(element).color);
    const front = luminance();
    return (Math.max(front, behind) + 0.05) / (Math.min(front, behind) + 0.05);
  });
}

async function isOpen(message: Locator): Promise<boolean> {
  return message.evaluate((node) => (node as HTMLDetailsElement).open);
}

async function openInbox(page: Page, phone: boolean) {
  if (phone) {
    await page.getByRole('button', { name: /^More/ }).click();
    await page.getByRole('menuitem', { name: /^Inbox/ }).click();
  } else await page.getByRole('button', { name: /^Inbox/ }).click();
}

for (const layout of layouts) {
  test(`messages of other sessions are folded on ${layout.device} in ${layout.scheme}`, async () => {
    const home = mkdtempSync(join(tmpdir(), 'ovh-session-messages-'));
    const { runtime, path } = await fixture(home);
    const browser = await chromium.launch();
    const phone = layout.device === 'phone';
    const shot = async (page: Page, name: string) => {
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `${name}-${layout.device}-${layout.scheme}.png`),
        });
    };
    try {
      const page = await browser.newPage({
        viewport: { width: layout.width, height: layout.height },
        colorScheme: layout.scheme,
        reducedMotion: 'reduce',
        ...(phone ? { isMobile: true, hasTouch: true } : {}),
      });
      page.setDefaultTimeout(7500);
      await page.goto(new URL(path, runtime.url).href);
      const messages = page.locator('[data-session-message]');
      await messages.nth(2).waitFor();
      const [reply, sent, question] = [messages.nth(0), messages.nth(1), messages.nth(2)];
      expect([await isOpen(reply), await isOpen(sent)]).toEqual([false, false]);
      expect(await question.evaluate((node) => node.tagName)).toBe('DIV');
      await question.getByText('Should the van come at nine?').waitFor();
      const line = sent.locator(':scope > summary');
      await line.getByText('Message from report-agent', { exact: true }).waitFor();
      await reply.getByText('Message from planner', { exact: true }).waitFor();
      expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await sent.evaluate((node) => getComputedStyle(node).borderLeftWidth)).toBe('4px');
      for (const text of await line.locator('span span, :scope > span').all())
        expect(await contrast(text)).toBeGreaterThanOrEqual(4.5);
      await shot(page, 'folded');

      const call = page.getByRole('link', { name: 'View send_to_session call' });
      expect(await call.isVisible()).toBe(false);
      if (phone) await reply.locator(':scope > summary').tap();
      else {
        await reply.locator(':scope > summary').focus();
        await page.keyboard.press('Enter');
      }
      await call.waitFor();
      await reply.getByText(answer, { exact: true }).last().waitFor();
      await reply.getByText('relay', { exact: true }).waitFor();
      await reply.getByText('Result details', { exact: true }).click();
      await reply.getByText('{"boxes":12}').waitFor();
      await shot(page, 'open');
      await call.click();
      const tool = page.locator('#tool-call_00000000000000000000000001');
      expect(await isOpen(tool)).toBe(true);
      if (phone) await reply.locator(':scope > summary').tap();
      else {
        await reply.locator(':scope > summary').focus();
        await page.keyboard.press('Space');
      }
      expect(await isOpen(reply)).toBe(false);

      // A result in the inbox jumps to its reply, which unfolds and takes the focus.
      await openInbox(page, phone);
      await page.getByRole('tab', { name: /^Results/ }).click();
      await page
        .getByRole('list', { name: 'Inbox items' })
        .getByRole('button', { name: /send_to_session|everything is ready/ })
        .click();
      await page.getByRole('button', { name: 'View result in conversation', exact: true }).click();
      await page.locator('#result-4[open] > summary:focus').waitFor();
    } finally {
      await browser.close();
      runtime.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
}
