import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium, webkit } from './engines';
import type { ConversationSelection, InboxStatus } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../fixtures/runtime';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const topic = 'Kitchen renovation';
const context = 'We are picking the tiles; the grey floor tiles are already ordered.';
/** As long as a topic may be, without a place to break. */
const long = 'Renovation'.repeat(8);

async function fixture(home: string) {
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt = "Message topic fixture"
[profile.live]
adapter = "fake"
[profile.summary]
enabled = false
`,
  );
  const runtime = startTestRuntime({ home, cwd: home, port: 0 });
  const token = createToken({ home, cwd: home }, 'planner');
  const post = async (path: string, body: object, bearer?: string) => {
    const response = await fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(bearer
          ? { Authorization: `Bearer ${bearer}` }
          : { 'Idempotency-Key': crypto.randomUUID() }),
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as unknown;
  };
  const { conversation } = (await post('v1/conversations', {})) as ConversationSelection;
  const notify = (text: string, subject: object) =>
    post('v1/messages/notify', { text, priority: 'silent', sender: 'planner', ...subject }, token);
  await notify('The tiler comes on Monday at eight.', { topic, context });
  await notify('The parcel arrived.', {});
  await notify('The quote is in.', { topic: long });
  await post(
    'v1/messages/ask',
    {
      question: 'Which wall tiles should I order?',
      sender: 'planner',
      idempotency_key: 'walls',
      topic,
      context,
    },
    token,
  );
  return { runtime, path: `c/${conversation.id}` };
}

const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

for (const [name, engine] of [
  ['chromium', chromium],
  ['webkit', webkit],
] as const)
  for (const scheme of ['light', 'dark'] as const)
    test(`topic and context sentence on a phone in ${name}, ${scheme}`, async () => {
      const home = mkdtempSync(join(tmpdir(), 'ovh-message-topic-'));
      const { runtime, path } = await fixture(home);
      const browser = await engine.launch();
      const shot = async (page: Page, view: string) => {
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
        const messages = page.locator('[data-session-message]');
        await messages.nth(3).waitFor();
        const [named, plain, question] = [messages.nth(0), messages.nth(1), messages.nth(3)];
        await named.locator('summary [data-topic]').getByText(topic).waitFor();
        expect(await named.locator('[data-context]').isVisible()).toBe(false);
        expect(await plain.locator('[data-topic],[data-context]').count()).toBe(0);
        await question.locator('[data-topic]').getByText(topic).waitFor();
        await question.locator('[data-context]').getByText(context).waitFor();
        expect(await overflows(page)).toBe(false);
        await shot(page, 'folded');

        await named.locator(':scope > summary').tap();
        const sentence = named.locator('[data-context]');
        await sentence.getByText(context).waitFor();
        const text = named.getByText('The tiler comes on Monday at eight.').last();
        expect((await sentence.boundingBox())!.y).toBeLessThan((await text.boundingBox())!.y);
        await shot(page, 'open');

        // What the conversation showed counts as read. Wait for that, so that the inbox does not
        // move rows between its two sides under the reader.
        const unread = async () => {
          const response = await fetch(new URL('v1/inbox/status', runtime.url));
          return ((await response.json()) as InboxStatus).unreadCount;
        };
        for (let tries = 0; (await unread()) && tries < 150; tries++) await Bun.sleep(50);
        expect(await unread()).toBe(0);
        await page.getByRole('button', { name: /^More/ }).tap();
        await page.getByRole('menuitem', { name: /^Inbox/ }).tap();
        await page.getByRole('tab', { name: /^Read/ }).tap();
        await page.getByRole('tab', { name: /^Notices/ }).tap();
        const list = page.getByRole('list', { name: 'Inbox items' });
        const row = list.getByRole('button', { name: /tiler comes/ });
        await row.locator('[data-topic]').getByText(topic).waitFor();
        expect(await list.locator('[data-context]').count()).toBe(0);
        expect(await overflows(page)).toBe(false);
        await shot(page, 'inbox');
        await row.tap();
        await list.locator('[data-context]').getByText(context).waitFor();
        await shot(page, 'inbox-detail');
      } finally {
        await browser.close();
        runtime.close();
        rmSync(home, { recursive: true, force: true });
      }
    }, 30_000);
